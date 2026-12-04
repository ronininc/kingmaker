# W2 Safe-Box MD Intake (cloud re-entry)

Kingmaker Consolidated Build, workstream W2. Governing spec:
`../SPEC.md` (W2 section).

Cloud brains hand Kingmaker MDs written from their mental model. This
module is the only door: an MD is read **only inside the safe box**,
inspected by the document REA-inspect battery, and only then — as a
sanitized copy, with provenance — may it join the method library or
become a sealed task package for local execution. The cloud never
executes and never touches the machine.

## Layout

- `src/inspect.mjs` — the battery: size/shape gates, estate-format
  front-matter schema, embedded-instruction (prompt-injection)
  detection, path/link safety, provenance capture. Verdicts: `admit` /
  `admit-with-redactions` (each listed) / `refuse` (named reasons).
  Canonical verdict records with clock-free digests (armor scan.mjs
  pattern, rules version `md-inspect-rules/1`).
- `src/safebox.mjs` — the boundary: quarantine chamber (0700/0600),
  inspect-then-admit at the gate, method library + provenance sidecars,
  sealed task packages, hash-chained append-only ledger. Raw text is
  read only inside this module and never returned by any API.
- `src/cli.mjs` — the four manifest tools (see `tools-manifest.json`).
- `test/run-tests.mjs` — 36-check suite.
- `test/run-e2e.sh` — real CLI end-to-end run; receipts in `runs/`.
- `WIRING-INVENTORY.md` — wired / not-wired, with reasons.

## Usage

```sh
node src/cli.mjs --root ./data submit_md some-method.md
node src/cli.mjs --root ./data inspect <intake_id>
node src/cli.mjs --root ./data admit <intake_id>
node src/cli.mjs --root ./data library_list
```

Zero external dependencies. Node >= 20. Local commits only; never push.
