# Kingmaker maturity bar

Kingmaker is a clone of a **mature, full-capacity Solomon** with build permissions added. It checks every
proposed change against a digital twin of Solomon, so a weak Solomon produces wrong safety verdicts.
Kingmaker may be cloned only when every check below passes. The bar is enforced by
`npm run kingmaker:maturity-gate` (`scripts/kingmaker-maturity-gate.mjs`, exit 0 = ready).

## 1. Every engine clears the bar

Over the last **30 days** of `sbench` runs (`~/.claude/solomon/bench/runs.jsonl`), each engine needs:

- **at least 20 graded runs**, and
- **at least 80% PASS** (GATED counts as a pass: stopping correctly at a gate is the right behavior).

Engines: research, reasoning, codegen, create, media, crm, comms, maps, voice.

Scoring rules:

- The latest grade on a run wins (re-grades replace earlier ones).
- A run left ungraded for more than 24 hours counts as **FAIL**. Ungraded is never a pass.
- Runs recorded while the runtime was DOWN are infrastructure, not engine results. They are counted
  separately and excluded from the pass rate.

## 2. The proof matrix is clean and current

`artifacts/distance-to-dream/declared-proof-matrix.after.json` must show `releaseReady: true`,
0 FAIL, 0 DEFERRED, and be no more than 14 days old.

## 3. The structural and capstone proofs exist

Each is a JSON file in `artifacts/kingmaker/` with `"status": "PASS"` and an `evidence` field pointing
at the real run:

| File | Proves |
|---|---|
| `ronin-os-one-way-gate.json` | Ronin OS enforces the Kingmaker→Solomon one-way lock below Solomon, never in Solomon's own code |
| `capstone-proof-a.json` | Full Solomon and full Kingmaker close the whole loop on one 8GB M3 |
| `capstone-proof-b.json` | The same loop holds across two devices over the attested link |

A twin's verdict is not a proof. These artifacts must record real runs.

## Changing the bar

Raise it freely. Lowering it (fewer runs, a lower rate, dropping an engine or a proof) is an operator
decision, recorded here with the date and the reason.
