# W4 — Colloquial Method Invocation

Kingmaker Consolidated Build, workstream W4. Doctrine (Robbie, 2026-10-29
19:57 MST): method files respond to colloquial commands in normal English,
regardless of the speaker's education level. The conductor maps
plain-language requests to the correct method and executes its contract. No
syntax, no jargon at the surface.

This is **deterministic product code** — term/synonym matching over method
metadata plus a plain-language synonym layer. No LLM call, no network, zero
external dependencies (Node.js stdlib only). It runs offline on the 8 GB
profile, conducted by a tiny local brain.

## How it works

1. **Method index** (`src/build-index.js`) — scans the real method corpora
   read-only and builds `data/method-index.json` with a receipt
   (`data/index-receipt.json`, counts per source):
   - `/opt/muse/skills/*/SKILL.md` (system skills)
   - `~/workspace/custom-skills/*/SKILL.md` (custom skills)
   - the agents256 registry (256 agent definitions with purpose/trigger text
     and declared input schemas)
   - `~/workspace/weights-hunter/methods/*.method.md` (when present)

   Each entry carries weighted terms (name/title ×3, trigger ×2,
   description/steps ×1), an IDF table over the whole corpus, and the
   method's contract (declared steps/headings + required inputs).

2. **Colloquial mapper** (`src/mapper.js`) — expands a request into scored
   canonical terms through, in strength order: multi-word plain phrases,
   direct equivalents (identity-grade: pictures→media), literal words, the
   synonym layer, and bounded edit-distance typo tolerance. Scoring rules
   that keep it honest:
   - only literal words score at full field weight; every inference
     (phrase/synonym/typo) caps at field weight 2;
   - typo reads of short target terms (≤4 letters) are halved — they are
     coincidence-prone ("code"≈"core", "dog"≈"doc");
   - IDF damping + pivoted length normalization, so long playbooks cannot
     outvote short focused methods on bulk;
   - eligibility: a candidate needs converging evidence (2+ origins with a
     name-grade hit, one very strong hit, one origin carrying 5+ points of
     non-typo evidence, or 3+ origins at a confident total).

   Outcomes: **selected** (confident, with contract + per-term evidence),
   **clarification** (rivals within 20% that are themselves eligible —
   named in plain words), **no-method** (honest; names the W2 seam).

3. **Synonym/plain-language layer** (`data/synonyms.json`) — data, not code:
   `phrases` (whole everyday sayings → method vocabulary), `words`
   (associative everyday words), `directWords` (identity-grade equivalents).
   Extend the data file to teach it new plain speech; no code change.

4. **Execution-contract harness** (`src/plan.js`) — DRY-RUN ONLY. Given a
   selection, emits the ordered plan from the method's declared contract,
   with required inputs and missing inputs reported in plain language
   ("I still need: what the job is, in your own words"). The plan is the
   hand-off to **W1 (the box/runner)**, which owns execution.

## The conversation layer (2026-10-30)

Doctrine (Robbie, 2026-10-30): conversation, not command — the owner
speaks naturally and inconsistently; the SYSTEM carries the consistency
burden. Three pieces sit in front of the mapper:

5. **Intent classifier** (`src/intent.js`) — classifies an owner utterance
   as **question** (topic: todos / asks / records — answered from records
   in place, never filed as an order), **order**, **approval**, or
   **unclear** (statements, discussion, hedges — nothing files).
   Compositional feature analysis — framing, modality, subject, assent
   composition, reported-speech and hedge vetoes — never phrase tables:
   "yep", "go for it", "make it happen", "run it", "get it done", "do it"
   and their kin all read as approval by construction, while "what would
   it take to get it done?" (a question), "maybe later" (a hedge), and
   "he said go for it yesterday" (reported speech) do not. Orders also
   pass the **reserved-set screen** (money-out, key-lifecycle,
   public-publishing, denylist, irreversible — the same signatures as
   W5's gate), so a reserved act is visible at the surface.

6. **Invocation router** (`src/invoke.js`) — the surface's single entry
   point. Outcomes: question / approval / unclear / **parked-reserved**
   (screen fires first — never mapped, never hunted) / method /
   clarification / **hunt**. The hunt door is the bounty-hunting doctrine
   at this layer: an order matching NO method is accepted as a bounty —
   the job text preserved verbatim, a research request escalated in the
   escalation loop's shape (Kingmaker researches in the background; the
   W2 intake is the authoring seam when research lands a method). Never a
   silent no-match, never a dead end, never "which tool should I use?"
   bounced back to the owner. The daemon-side hunt machinery is W1-track.

7. **Intent-approval records** (`src/approval.js`) — the intent-agnostic
   approval path into W5's churn gate. A classified approval mints
   `releases/<jobId>.intent-approval.json` in the churn home; W5's
   `release_parked_intent` releases an **ambiguous** park on it. Fail-
   closed at both ends: the record cannot be minted for a reserved-set
   category, and the gate refuses every reserved category by name — a
   spoken approval never releases a reserved act; those release only on
   the owner's file-drop release record.

## Seams

- **No method → HUNT → W2**: at the router, a `no-method` mapper result
  becomes the hunt outcome; the W2 safe-box intake is its authoring seam
  (an attached cloud brain authors the method MD, Kingmaker reads it
  inside the armor-wrapped safe box, it joins the library, and
  `method_index_build` re-indexes).
- **Plan → W1**: `method_plan` output is the W1 hand-off object. W4 never
  executes a method.
- **Approval → W5**: the intent-approval record contract above.

## Run it

```sh
node src/cli.js build-index
node src/cli.js invoke "bok me a fligt to chicago plz, sumthin cheap"
node src/cli.js plan "look over this code before we ship it" '{"task":"review the diff"}'
node src/cli.js classify "whats on my todo list today"
node src/cli.js route "fix the leak under my kitchen sink"
node src/cli.js approve "get it done" --job <parkedJobId> --category ambiguous --home <churnHome>
node test/run-battery.js          # mapper battery -> test/BATTERY-REPORT.md
node test/run-intent-battery.js   # intent battery -> test/INTENT-BATTERY-REPORT.md
node test/run-invoke-battery.js   # invoke battery -> test/INVOKE-BATTERY-REPORT.md
node test/run-assembled.js        # assembled fixture pass -> runs/ASSEMBLED-RUN-<date>.md (FIXTURE-GRADE)
```

## Batteries (real index, real corpora)

- **Mapper battery**: 31 colloquial phrasings (27 original + 4 pipeline-
  prior cases), **31/31 strict hits**. The historical `hunter-reel-long`
  misrank (26/27 at the first run) was fixed by the pipeline prior —
  commit `ef93055`: a declared-pipeline marker at index time, a stage-
  field weight raise, and a gated scoring prior. Before/after on that
  case: clarification with reel-conductor #2 (18.1 vs 19.8) → **selected
  weights-hunter:reel-conductor** (22.2 vs 19.8). Negative controls are
  byte-identical with the prior disabled. `test/BATTERY-REPORT.md`,
  design `W4-PRIOR-DESIGN.md`.
- **Intent battery**: 43 utterances, **43/43** — the verbatim production
  failure ("whats on my todo list today" → question/todos), the approval
  paraphrase set, and the must-not-approve negatives (questions about the
  work, hedges, reported speech). `test/INTENT-BATTERY-REPORT.md`.
- **Invoke battery**: 9 routing cases over the real index, **9/9** —
  3 hunts with bounties preserved verbatim, the reserved-never-hunts
  guard, method/clarification/question/approval/unclear passthroughs.
  `test/INVOKE-BATTERY-REPORT.md`.
- **Assembled run**: 6/6 steps, FIXTURE-GRADE (real modules + the real
  W5 CLI in a temp churn home; live brain wiring remains the install-
  time host pass). `runs/ASSEMBLED-RUN-*.md`.

## Files

- `src/tokenize.js` — tokenization, stemming, edit distance
- `src/build-index.js` — index builder + receipt
- `src/mapper.js` — the colloquial mapper (incl. the pipeline prior)
- `src/plan.js` — dry-run execution-contract harness
- `src/intent.js` — the semantic intent classifier + reserved-set screen
- `src/invoke.js` — the invocation router (incl. the HUNT door)
- `src/approval.js` — intent-approval record minting (W5 seam)
- `src/cli.js` — CLI for all six tools
- `data/synonyms.json` — plain-language layer (data)
- `data/method-index.json`, `data/index-receipt.json` — built index + receipt
- `tools/manifest.json` — tool wiring manifest (invoke_colloquial,
  method_index_build, method_plan, classify_intent, route_owner_input,
  intent_approval_record)
- `WIRING-INVENTORY.md` — wired / not-wired inventory
- `test/battery.json`, `test/run-battery.js`, `test/BATTERY-REPORT.md`,
  `test/battery-results.json` — mapper battery and its real run
- `test/intent-battery.json`, `test/run-intent-battery.js`,
  `test/INTENT-BATTERY-REPORT.md`, `test/intent-battery-results.json` —
  intent battery and its real run
- `test/invoke-battery.json`, `test/run-invoke-battery.js`,
  `test/INVOKE-BATTERY-REPORT.md`, `test/invoke-battery-results.json` —
  invoke battery and its real run
- `test/run-assembled.js`, `runs/` — the assembled fixture pass + receipts
