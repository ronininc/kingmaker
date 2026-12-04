# Weekly "Distance to the Dream" status refresh — RUNBOOK

This is the self-contained procedure the weekly scheduled task follows. It runs with **no memory of
the conversation that created it**, so everything it needs is here. The north star: keep the chart
**honest** — every point on it is proof-backed, `solid = banked on origin/main`, `hatched = built &
proven but its PR has not landed on main`, `red/white = still to the dream`. Never inflate a number.
If you cannot ground a change in evidence this run, leave that engine's number where it is.

- **Artifact URL (republish target):** https://claude.ai/code/artifact/1fa77377-cd72-449a-aff4-f2ffbee094fd
- **Title (keep stable):** `Distance to the Dream` · **Favicon (keep):** 🎯
- **Repo:** `/Users/robbiebrown/Projects/TSS`

## Step 1 — Gather deterministic ground truth
```bash
cd /Users/robbiebrown/Projects/TSS
node scripts/solomon-dream-status.mjs
```
Read its output and the JSON it wrote under `docs/dream-status/evidence/<date>.json`. It reports:
- what landed on `origin/main` this week (grouped by commit scope) — this is the week's **real banked
  progress**;
- open PRs;
- **⚠ MERGED-but-NOT-on-main** — PRs GitHub calls merged whose merge commit is *not* an ancestor of
  `origin/main`. These are the #182/#183 trap: **draw them as pending (hatched), never as banked.**
  Confirm with `git ls-tree -r --name-only origin/main | grep <expected file>` before banking anything.

## Step 2 — Decide the honest deltas
For each engine that plausibly moved this week, verify against git — **not a PR label**:
- Banked (`v`, solid) only if the code is on `origin/main`: `git merge-base --is-ancestor <sha> origin/main`
  or `git ls-tree -r --name-only origin/main | grep <file>`.
- Proven-but-pending (`d`, hatched) if a branch/PR has it and its own proof passes, but it is not on main.
- Remaining (red) otherwise. Move a number only with evidence; cite it in the digest.
- Cheap proofs are fine to run for corroboration (e.g. `npx tsx tests/<suite>/run.ts`); do **not** run the
  flaky 8GB aggregate suites (`server:test:all`/`:core`/`:gated`).

## Step 3 — Read the live chart (required before you can republish)
Call the Artifact tool `action: "read"` on the URL above. It saves the full page to a file and only counts
as "viewed" once you **Read every line of that saved file**. Do that. The engine data lives in the inline
`<script>`: `var fams = [ … ]` where each engine is `{en, sh, v, d, de, lf}`. The overall bar is computed
from the engines (mean of `v`, and mean of `v+d`) — do not hard-code it. The keyhead already carries a
`Proven · PR not yet on main` hatched key.

## Step 4 — Apply the updates onto the read-back file
Edit only what changed: bump `v`/`d`, refresh `de` (what's done) and `lf` (what's left) for the moved
engines, and update the two `<p class="stamp">` lines + the `<p class="foot">` grounding paragraph to name
this week's banked/pending items. Recount references to the engine total if you add an engine.

## Step 5 — Strip the wrapper, then republish to the SAME url
The saved file is the *rendered* page: it begins `<!doctype html><html><head><!-- frame-runtime -->…</head><body>`
and ends `</body></html>`. The publisher re-adds that skeleton, so publish **only the inner content** — from
`<title>` through the final `</script>` (drop everything up to and including `</head><body>` and the trailing
`</body></html>`). Then:
- `Artifact` publish with `url:` the URL above, the stripped file as `file_path`, a one-line `description`,
  and a `label` like `"<date> weekly"`. **Do not** pass `favicon` (keep 🎯) and keep the `<title>`.
- If the publish is refused as "identical/hasn't viewed live version", re-run `action:"read"`, Read the saved
  file fully, then publish again. Never `force:true` without the operator asking.

## Step 6 — Log the week + report
Append one entry to `docs/dream-status/LOG.md` (newest at top) in this shape:
```
## <YYYY-MM-DD> — overall <banked> banked / <projected> projected
- Banked to main this week: <engines + one-line evidence>
- In flight (proven, PR not on main): <items>  ⚠ <any merged-but-not-on-main PRs>
- Still the frontier: <the 2–3 nearest remaining passes>
```
Then give the operator a short (3–5 line) status: the two overall numbers, the week's biggest mover, and
any ⚠ merged-but-not-on-main reconcile they should action. Keep it terse (the operator's answer contract).

## Gotchas (hard-won)
- **PR label ≠ on main.** GitHub marked #182 and #183 MERGED while their files were absent from `origin/main`
  (stacked/retarget merges into a base branch, not main). Always git-verify. The evidence script flags this.
- **Wrapper double-wrap** breaks the page — always strip to `<title>…</script>` before publishing.
- **Read-before-publish** — the Artifact tool refuses a republish until you've Read the full saved live file.
