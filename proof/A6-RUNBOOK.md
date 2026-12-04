# A6 Runbook — Task Identity, Live In-Install Run (owner's Mac sitting)

**What this proves:** the last fixture leg of task identity. On this VM the request
path's pull leg is DONE-PROVEN live (`proof/task-identity-live-proof-output.txt`: a
DIFFERENT task pulled a real 1 MiB portion of the serving brain from the real private
repo through the production binding; the repeat served warm with measured zero pull
traffic) — but the MODEL leg ran over a fake Ollama transport, because no local runtime
exists on the VM. This run closes that leg in the owner's own install, against the real
local model, with nothing fixture anywhere in the path.

**Script:** `scripts/a6-task-identity-live-run.mjs` (in this tree; run it from the
tree's root inside the install being proven).

## Before you start (owner acts, in order)

1. **Ollama is running** with this Mac's class writer pick installed. The script
   detects the class itself and names the pick; if it is missing it stops and prints
   the exact pull command (`kingmaker models library pull <tag>`). Run that, then
   re-run the script.
2. **Library access:** either `KINGMAKER_LIBRARY_TOKEN` is set in the shell
   environment, or `gh` is signed in (`gh auth status`). The script never prints the
   token; it only reports whether the catalog read succeeded.
3. Node ≥ 22, from the tree root: `cd <the kingmaker-sockets-build tree>`.

## The run (one command)

```
node scripts/a6-task-identity-live-run.mjs
```

It works in `/tmp/a6-task-identity` (corpus file only; pass another folder as the
first argument to keep it). It makes **one** real portion pull of 1 MiB from the
private Brain Library repo (the phase-1 hunt) and three local model calls at most
(phases 1 and 3; phase 2 dispatches nothing). No other network traffic.

## Expected output (JSON lines, in order)

| Step | Expected |
|---|---|
| `machine` | this Mac's chip/RAM and its profile class |
| `catalog` | `models: 41`, the class's `writerPick`, `hasHostedWeights: true` |
| `runtime` | `writerPickInstalled: true` |
| `1-new-task` | `ok: true`, `verdict: "DIFFERENT"`, `huntFired: true`, `hunt.pulled: true`, `hunt.bytesMoved: 1048576`, a real model answer in `answerPreview` |
| `2-corpus-reloaded` | `corpusSize: 1`, `persistedBytes` > 0 |
| `2a-repeat-task` | `verdict: "SAME"`, `via: "fingerprint"`, `servedFrom: "corpus"`, `huntFired: false`, `verbatimFiledAnswer: true` |
| `3-rephrased-task` | `verdict: "SAME"`, `via: "similarity"`, `servedFrom: "corpus-method"`, `huntFired: false`, `freshAnswer: true` (usually — a model may rarely repeat itself verbatim; `freshAnswer: false` alone does not fail the run) |
| `done` | `ok: true`, "A6 PASS" |

Any failure prints `{ step, ok: false, reason }` naming the exact precondition or
assertion that failed, and exits 1 — nothing is retried silently, and a GitHub 429
surfaces as the hunt's recorded `RATE_LIMITED` reason (stop; do not re-run in a loop).

## What a PASS upgrades

Task identity + production hunter: **DONE-PROVEN** end-to-end (signal → production
pull → real local dispatch → warm corpus serve), replacing the VM grade of
DONE-PROVEN (pull leg) + fixture (model leg). Record the run's full output beside
this runbook as `proof/a6-task-identity-live-output.txt` when it passes.
