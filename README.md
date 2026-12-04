# W5 — Churn Autonomy (Kingmaker Consolidated Build)

Routine production churn is Kingmaker's standing job: it runs **without approvals and
without Robbie conducting**. The counterexample this fixes is the 256 programme, minted
by hand through Muse with Robbie conducting. Bounds are the **reserved set**, which
still reaches Robbie and is never executed by churn: (1) money moving out, (2) key
lifecycle and signing, (3) public publishing, (4) denylist-class decisions,
(5) irreversible/destructive acts. Everything else churns.

Node.js, zero external dependencies. Local commits only; nothing here publishes,
sends, pays, or touches a key.

## Layout

```
lib/ledger.mjs    append-only office-ledger.jsonl, k-office event style ({ at, type, ... })
lib/gate.mjs      the reserved-set classifier — fail-closed, runs before execution
lib/jobs.mjs      job model, submission, stage dirs, owner-record release
lib/handlers.mjs  skill-mint / agent-mint / library-index / format-gate
lib/executor.mjs  standing-authority executor: gate -> claim -> run -> settle, no prompts
lib/tools.mjs     tool manifest (name, purpose, schema) + implementations
bin/churn.mjs     CLI over the manifest tools
test/             node:test suite (16 tests)
runs/             run-e2e.sh + e2e-1.log + receipts-1/ — the real end-to-end run
```

## The churn home

A churn home is one directory tree (created by `submit_job` / `churn init`):

```
pipeline/{inbox,claimed,done,failed,refused,parked}/   stage dirs (k-office runner vocabulary)
library/          the scratch library mint jobs write into
reports/          one <jobId>.parked.json per parked job + PARKED.md index for Robbie
releases/         where the owner drops release records
office-ledger.jsonl   every transition, append-only
```

Stage vocabulary and ledger discipline mirror `~/workspace/k-office/lib/runner.mjs` and
`~/workspace/k-office/lib/k-office.mjs` (read-only ancestors; not imported, not edited —
this package stands alone with zero deps). Reserved category names mirror k-office's
`PROPOSAL_CLASSES`: `money-out`, `key-lifecycle`, `public-publishing`, `denylist`,
`irreversible`, plus `ambiguous` for the fail-closed park.

## Job model

A job is `{ schema, id, class, spec, inputs, outputTarget, state, queuedAt, history }`.
The job file is the job's one representation: it moves between stage dirs, never copies,
and accumulates its record as it travels. Classes:

- **skill-mint** — author a `SKILL.md` (+ `skill.yaml`) from a brief `{ name, title, brief, steps?, checks?, boundaries? }`.
- **agent-mint** — author an `AGENT.md` from a brief `{ name, description, purpose, methods?, decisions?, failures?, boundaries?, output? }`.
- **library-index** — rebuild a flat `INDEX.md` over a library dir.
- **format-gate** — validate every definition under a target dir against the estate format:
  required sections present, frontmatter complete (agents), no placeholders, no
  fabricated-claim markers, minimum substance. Any failure fails the job with per-file verdicts.

Minting uses open-source tooling only: this estate's own Node runtime and templates
derived from estate exemplars — SKILL.md from `/opt/muse/skills/documents/SKILL.md` and
its sibling `skill.yaml`; AGENT.md from the clean-room definitions, e.g.
`~/workspace/harvest-rajshalem5-2026-10-29/clean-room-builds/tranche-1/rust-expert/AGENT.md`.
Minted bodies come from the brief itself; boilerplate sections are procedural and make
no factual claims, so a fresh mint passes the format-gate on its first run.

## Standing authority — the absence of a gate, proven

`lib/executor.mjs` contains no approval prompt, no interactive input, no TTY or
environment check: a test scans the execution-path sources for prompt machinery and the
real e2e run drains with **stdin closed** (`</dev/null`). Jobs run because the standing
order says they run; only the reserved-set gate can stop one, and it stops it by parking.

## The reserved-set gate (fail-closed)

Before execution, `classifyJob` scans the job's class, spec, inputs, and output target:

- A strong reserved signature → **parked** with the named category, a ledger trail
  (`gate-verdict`, `job-parked`, `reserved-report`), and a report entry for Robbie.
  The handler never runs; not one instruction of the reserved act executes.
- An unknown class, a missing output target, a too-thin spec, or a weak external-effect
  signal (post / upload / send / email / deploy / hedged wording) → **parked as
  `ambiguous`**. Ambiguity parks; it never proceeds.
- Output targets are contained: handlers resolve targets inside the churn home and a
  job whose target escapes fails.

## Release

A parked job releases **only** on an explicit owner release record — a file the owner
drops at `releases/<jobId>.release.json`:

```json
{ "job": "<jobId>", "releasedBy": "owner", "ackCategory": "<parked category>", "at": "<iso>" }
```

The record must name the job and the exact parked category; its sha256 is ledgered.
Editing the parked job file does nothing (the executor never re-reads `parked/`).
Release closes the job as owner-taken with `executedByChurn: false` — **churn never
executes a reserved act, even released**; the owner performs it through their own channel.

## Use

```
node bin/churn.mjs --home <dir> submit <job.json>
node bin/churn.mjs --home <dir> run          # one drain pass, unattended
node bin/churn.mjs --home <dir> state [jobId]
node bin/churn.mjs --home <dir> release <jobId>
node bin/churn.mjs tools                     # the tool manifest
npm test                                     # 16 tests
bash runs/run-e2e.sh                         # the real end-to-end run (receipts: runs/e2e-1.log)
```
