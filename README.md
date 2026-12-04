# W1 — The Box: daemon activation runtime

Kingmaker is Pandora's box. Every pipeline has exactly **one daemon** — its
accountable owner. Daemons idle on a background task under standing authority
and act **only when their conditions fire**. Conditions are data. A job wakes
only the daemons it needs. Multi-engine jobs chain daemons by **reports**:
each stage concludes, writes its report, the next daemon consumes it —
operational data stays local, conclusions travel.

Governing spec: `../SPEC.md` (W1). Zero external dependencies; Node ≥ 20.

## Layout

| Path | What |
|---|---|
| `registry/daemons.json` | Declarative daemon registry (the default 3 pipelines) |
| `src/registry.mjs` | Registry validation — refuses a second daemon for any pipeline |
| `src/conditions.mjs` | Condition engine: `schedule`, `pipeline-state`, `report-arrival`, `chat-summon` |
| `src/reports.mjs` | Conclusion-report schema: conclusions + artifact refs only, bulk payload refused |
| `src/box.mjs` | The runtime: selective wake, report chaining, reserved-set parking, instant/long surfaces |
| `src/tools.mjs` | Tool dispatch for the five callable tools in `tools.manifest.json` |
| `tools.manifest.json` | Tool manifest (name, purpose, parameter schema) |
| `WIRING.md` | Wired / not-wired inventory |
| `test/box.test.mjs` | Fixture-grade test suite (`npm test`) |
| `scripts/e2e.mjs` | Real end-to-end run on this machine (`npm run e2e`) → `runs/e2e-receipt.json` |

## Doctrine, in code

- **One daemon per pipeline.** `validateRegistry` throws
  `registry refuses a second daemon for pipeline "…"`. There is no merge path.
- **Chat summon is structural.** `normalizeConditions` appends a
  `chat-summon` condition to every daemon's effective set. A registry entry
  that tries to disable it fails validation. No opt-in, no opt-out.
- **Pipeline state is real.** Each pipeline gets the K Office runner's stage
  tree — `inbox/ claimed/ done/ failed/ refused/ parked/`
  (vocabulary taken verbatim from `~/workspace/k-office/lib/runner.mjs`) —
  and a job file is *moved*, never copied, between stage dirs.
  `pipeline-state` conditions count actual files in those dirs.
- **Reports are the only thing that travels.** A stage-2+ handler receives
  `{ report }` and nothing else — never the job input. Reports refuse
  payload-shaped fields (`payload`, `data`, `bulk`, `body`, `raw`, `input`)
  and are size-capped, so conclusions cannot smuggle operational data.
- **Selective wake is provable.** Every wake and every checked-and-idle
  evaluation is written to the run ledger (`<stateRoot>/ledger.jsonl`).
  `box.snapshot()` reports per-daemon `started / wakeCount / handlerRuns`;
  a daemon that never started is visible as `started: false`.
- **Reserved set parks, never executes.** Jobs requesting money-out,
  key-lifecycle, public-publishing, denylist, or irreversible/destructive
  actions are moved to `parked/` before any handler runs, with the reserved
  class recorded. They wait on the owner's word.
- **Surface.** Instant job → exactly `{ jobId, status, result }`.
  Long job → `{ jobId, status, handle }` immediately; `job_state` and
  `evidence_feed` read its real on-disk/ledger state while it runs.
  The evidence feed is data; no UI is built here (see `WIRING.md`).

## Run it

```bash
npm test          # fixture suite (supporting evidence)
npm run e2e       # real end-to-end run; receipt at runs/e2e-receipt.json
```
