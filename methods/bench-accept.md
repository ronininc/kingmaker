# bench-accept

- **Name:** bench-accept
- **Purpose:** The acceptance proof, run on THIS physical unit: the fresh-install loop — download, install, read, replicate, ask, improve — passes end-to-end on the kit before it may ship. A kit does not leave the bench until the loop passes on that unit; a fleet-mate passing proves nothing about this box.
- **Version:** 0.1 (DRAFT — enters routing only after the prove-gate, per the method-file lifecycle)
- **Resource class:** local-only · the unit under test · hardware floor: the kit being accepted

## Preconditions

- `bench-provision` has passed for this unit (`shipState: "provisioned"`).
- The unit is in its shipping configuration: the same RAM/storage/cooling it will be delivered with. Accepting one configuration and shipping another is a false proof.
- Tether kits: acceptance runs against the bench ORIGIN the node is enrolled to; the loop steps below apply to the surface the node serves (the origin does the work; the node proves it can carry the loop).

## Inputs

- The provisioned unit (serial, kit id).
- A known acceptance source document (a fixed local text the read/replicate steps use, so results are comparable across units).
- The per-unit acceptance file to be written: `ledger/acceptance/<serial>.json` (shape below).

## Steps — the loop, in order

1. **Download.** Fetch the current Kingmaker payload the way a customer would (the one-paste install path), on this unit, over its own network. Record time and result.
2. **Install.** Complete the install fresh on this unit and confirm the signed-install state (Launcher hash match, per bench-provision).
3. **Read.** The installation reads the acceptance source document and returns its content faithfully — the read-back matches the source (spot-check head, middle, tail; a summary is not a read).
4. **Replicate.** The installation reproduces the document's structure/content as its own artifact (the read-replicate half of the loop): the replication is compared against the source and matches on the checked points.
5. **Ask.** Put questions whose answers are IN the source document; the installation answers from the document, with the source line findable for each answer. An answer not in the document is a failure of this step, however plausible it sounds.
6. **Improve.** Give the installation a correction or an addition to the document; it applies the change and the changed artifact shows it, with the receipt trail the system keeps. The loop closes: it read, it replicated, it answered, it improved.
7. **Responsiveness check.** Throughout: time-to-first-response on the ask step is observed, and the unit shows no swapping or thermal-throttle flags under the loop's load (origin floor: the loop runs on the resident set, conductor asleep unless the loop wakes it).

## Verification

- Every step's result is written into the acceptance file AS IT RUNS — a file written from memory afterwards is not a record.
- The acceptance file shape (`ledger/acceptance/<serial>.json`):

```json
{
  "schema": "ronin.hardware-bench/acceptance/1",
  "serial": "RB-ORIGIN-FLOOR-20261028-001",
  "kit": "origin-floor",
  "at": "<ISO-8601>",
  "tech": "<bench tech>",
  "steps": {
    "download":  { "ok": true, "evidence": "<what was observed>" },
    "install":   { "ok": true, "evidence": "<signed-install state observed>" },
    "read":      { "ok": true, "evidence": "<match points checked>" },
    "replicate": { "ok": true, "evidence": "<comparison result>" },
    "ask":       { "ok": true, "evidence": "<questions answered from source>" },
    "improve":   { "ok": true, "evidence": "<change applied + receipt>" }
  },
  "responsiveness": { "timeToFirstResponseMs": 0, "swapObserved": false, "thermalThrottle": false },
  "result": "pass"
}
```

- `result` is `"pass"` only when every step is `ok: true`. Anything else is `"fail"` with the failing step named — a flaky pass is a fail (assemble → freeze → test once; a re-run hoping for green is not a proof).

## Outputs

- `ledger/acceptance/<serial>.json` — this unit's acceptance record.
- The unit record updated: `acceptance: { result, at, file: "ledger/acceptance/<serial>.json" }`, and on pass only, `shipState: "accepted"`. From "accepted" the unit may move to `"shipped"` when it physically leaves — that transition is recorded when it happens, with the destination install/family it joins.

## Failure modes

- **Any step fails:** the unit stays "provisioned", `result: "fail"` is recorded with the step and evidence, and the unit goes back for diagnosis. The same unit may be re-accepted after a fix — the new acceptance file supersedes, the failed file is kept (the ledger does not rewrite history).
- **Loop passes but responsiveness is poor** (swapping, throttling, slow first response): fail. The floor spec's promise is *comfortably*; a unit that passes while swapping is not the kit that was sold.
- **Tether node passes, origin-side fault suspected:** re-run the ask step from the origin itself. If the origin fails it too, the fault is the origin's — record it against the origin's acceptance, not the node's.
