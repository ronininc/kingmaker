# W7 — Gated Update Push: the gate statement (release candidate)

W7 is **built and halted at its gates, by design** — the same posture as
W6 (`W6-GATE.md`). The mechanism is complete and suite-proven (17/17):
owner-copy binding against the W6 signer pin, bundle digest, single-use
owner approval records, the Armor scan seam, the injected push runner,
and the hash-chained update ledger. The acts that open the gate are not
the build's to perform. They are the owner's and the armor lane's, and
this document states exactly what they are and where they plug in.

## The binding (what makes a copy "his copy")

- The installation's owner identity is its **W6 family-registry signer
  pin** (`ronin.family-registry/1`: installationId + signerFingerprint,
  one signer per installation, a second refused in code).
- At install, the **owner-grant import** — the same owner act that seats
  the installation signer (W6 gate) — records the owner-copy binding:
  `owner-copy.json` in the install state dir, format `ronin.owner-copy/1`,
  naming the installation id and the pinned signer fingerprint,
  `boundVia: "owner-grant-import"`.
- `w7-update-push/src/owner-copy.mjs` reads both records and compares.
  W7 code never creates the binding. An installation whose grant import
  never ran, or whose signer differs, is a foreign copy for this
  capability: `update_push` refuses by name and the push runner is
  unreachable. The capability is not hidden in foreign copies — it is
  inert, and `update_push_status` says exactly why.

## Gate act 1 — the remote (install-time, owner's)

The release tree names no git remote. At install the owner sets
`update-push.config.json` (format `ronin.update-push-config/1`) in the
install state dir: `{ remote, branch }` — the remote being the Kingmaker
line (ronininc/kingmaker) per his order. Until then every push refuses
`UPDATE-REMOTE-NOT-CONFIGURED`.

## Gate act 2 — the Armor scan (armor lane, per update)

The real scanner is Scripture Armor itself, injected into
`pushUpdate({ scanner })` at assembly by the armor lane, as W6's sealer
is injected into `family_apply_package`. It receives the bundle digest +
manifest and returns its verdict over those exact bytes. Absent: halt
`AWAITING-ARMOR-SCAN`. Red: refuse `ARMOR-SCAN-NOT-GREEN`, approval left
unconsumed so a fixed bundle can be re-prepared and re-scanned.

## Gate act 3 — the recorded approval (owner's, per update)

One approval per update, naming the exact digest:
`releases/update-<digest>.approval.json`, kind
`kingmaker.update-approval/1`, recorded through the owner approval path
(the Kingmaker approver / vocal-consent chain — the owner's word lands as
this file at his tap, the W4/W5 file-record pattern). A successful push
consumes it (moved to `releases/consumed/`); it can never push twice.

## What is NOT part of the gate (already done, no owner act needed)

Binding checks, digest computation, approval find/consume discipline,
scan-seam halts, ledger, status reporting — built, tested, frozen with
this lane. No credential or key material exists in this package: the
push authenticates with the install machine's own git credentials, which
are the owner's machine's concern, exactly as his manual pushes today.

## Gate statement for the release

**W7 ships inert everywhere except the owner's grant-bound copy, and
even there it ships at `AWAITING-ARMOR-SCAN` + per-update owner
approval.** The first live push is an owner act at the origin
installation, after the install sequence lands: grant import (binding) →
remote config → scanner injection → prepare → scan → approve → push.
