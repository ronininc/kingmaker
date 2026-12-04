# W7 — Gated Update Push

Owner order (Robbie, 2026-10-31 15:53 MST): Kingmaker is to be "ready to
be downloaded once and for all with the ability to push gated approved
updates to his own github — but only my copy."

This lane is that ability, built to the estate's own patterns:

- **Only the owner's copy.** The capability binds to the installation's
  owner identity as W6 already defines it: the family registry's one
  pinned signer fingerprint. An installation becomes the owner's copy when
  the **owner-grant import** (owner act at install) records the binding.
  Every other installation — another owner's, or one never grant-bound —
  finds the push path **inert**: refused by name
  (`OWNER-COPY-NOT-BOUND`, `OWNER-COPY-SIGNER-MISMATCH`, …), checked
  before anything else in the push path. Not hidden — inert.
- **Gated, twice.** A push requires (1) a recorded owner approval —
  a `kingmaker.update-approval/1` record naming the exact bundle digest,
  dropped through the owner approval path (Kingmaker approver /
  vocal-consent chain), single-use — and (2) Scripture Armor's scan of the
  exact bytes returning an explicit **green** verdict. The scanner is an
  injected interface (Armor lane, at assembly); without it the push halts
  at `AWAITING-ARMOR-SCAN` — a missing scanner is never a pass.
- **One digest.** The bundle digest (deterministic per-file SHA-256
  manifest over the install tree) is what Armor scans, what the owner
  approves, and what the push recomputes and re-checks in the push call
  itself. Any drift between those acts refuses the push.
- **Remote is configuration, never code.** The tree names no git remote
  (verified 2026-10-31: zero remotes on every repo in this release). The
  install config (`update-push.config.json` in the install state dir)
  carries it, set by the owner at install — the Kingmaker line
  (ronininc/kingmaker) per the owner's order. Unset, the push refuses
  `UPDATE-REMOTE-NOT-CONFIGURED`.
- **Push mechanics.** The install tree is a git working copy of the
  Kingmaker line; the default runner `git push`es its committed state to
  the configured remote/branch (array-argument execFile, no shell). The
  runner is injected, like W6's signer/sealer: tests record with a
  fixture and never push. **No push was performed in this build** — on
  this VM the gate cannot pass by construction (no binding record, no
  scanner, no remote).

## Tools (registered in TOOL-REGISTRY.json via the wiring pass)

- `update_prepare` — compute + receipt the bundle digest. Ungated.
- `update_push_status` — read-only gate report; safe on any copy.
- `update_push` — the gated push (gate order: binding → remote →
  approval → armor scan → runner).

## Refusal / halt codes

`NO-INSTALLATION-SIGNER` · `OWNER-COPY-NOT-BOUND` ·
`OWNER-COPY-RECORD-INVALID` · `OWNER-COPY-INSTALLATION-MISMATCH` ·
`OWNER-COPY-SIGNER-MISMATCH` · `UPDATE-REMOTE-NOT-CONFIGURED` ·
`UPDATE-APPROVAL-MISSING` · `UPDATE-APPROVAL-DIGEST-MISMATCH` ·
`AWAITING-ARMOR-SCAN` (halt) · `ARMOR-SCAN-NOT-GREEN` · `PUSH-FAILED`.

Every prepare, refusal, and push lands in the install's hash-chained
`update-ledger.jsonl`.

## Tests

`node --test test/*.test.mjs` — 17 checks against the real W6 registry
mechanism, fixture scanner/runner at the injection seams.
