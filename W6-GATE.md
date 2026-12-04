# W6 — Family Armor: the owner gate (release candidate)

W6 (family protection extension) is **built and halted at its owner gate,
by design**. The mechanism is complete and suite-proven (14/14): family
registry (one signer per installation), enrollment validation (public
identity + fingerprint only, pairing-reference required), admission
records, per-device apply packages, coverage receipts, epoch-advance
revocation. Two acts in the flow are key-lifecycle acts and were never
the build's to perform. They are Robbie's, and this document states
exactly what they are and where they plug in.

## Owner act 1 — the installation-signer signature (per event, owner's tap)

- **Family admissions:** a device joins when the origin builds its
  admission record (`ronin.family-admission/1`, naming the installation,
  the pinned signer fingerprint, the device, the family epoch). The
  admission takes effect **only when the installation signer signs it**.
  Unsigned, the device stays `pending` and the marker verifies as
  nothing. Tool surface: `family_admit` halts at
  **`AWAITING-OWNER-SIGNATURE`** when no real signer is injected.
- **Revocation lists:** `family_revoke` advances the family epoch; the
  revocation list (`ronin.family-revocations/1`) publishes only when
  signed — same halt, same rule.
- **Where it plugs in:** at install/assembly on the origin installation,
  the real installation signer is injected into the W6 module surface
  (`w6-family-armor/src/enrollment.mjs`, `revocation.mjs`) in place of
  the fixture signer the tests use. Each admission and each revocation
  list is then a fresh owner tap, per event — there is no blanket
  pre-signing path, in code or in this plan.

## Owner act 2 — the Scripture Armor seal (armor lane, under owner's tap)

- **Apply packages:** the origin builds an apply-package manifest
  (`ronin.family-armor/1`: armor parts by name + SHA-256 + size, the
  family protection policy, addressed to exactly one device's identity
  fingerprint at the current epoch). Sealing that payload **to the
  device's identity is Scripture Armor's own operation**, run by the
  armor lane at assembly. Without an injected real sealer the package
  stops at **`AWAITING-ARMOR-SEAL`**, manifest in hand. Tool surface:
  `family_apply_package`.
- **Where it plugs in:** at assembly, the armor lane injects the real
  sealer into `w6-family-armor/src/apply-package.mjs` in place of the
  fixture sealer (a labelled non-crypto envelope that exists only so the
  mechanism is testable). The device-side runner then executes the apply
  plan — verify signer pin → verify admission → unseal in memory →
  install profile → coverage receipt.

## What is NOT part of the gate (already done, no owner act needed)

- Registry, enrollment validation, admission/package/receipt record
  shapes, epoch discipline, fail-closed usability checks, the coverage
  gap list (`family_status` names active-but-uncovered devices) — built,
  tested, frozen with this release.
- No key material exists in this package, ever: the registry stores
  public identities and fingerprints only; device private halves are
  born and stay on devices; the signer's private half is the owner's,
  used only at his tap. No armor-covered material was inspected or
  handled in this build.

## Gate statement for the release

**W6 ships at `AWAITING-OWNER-SIGNATURE` + `AWAITING-ARMOR-SEAL`.** The
release is complete without these acts; family devices enroll and armor
only when Robbie performs them at the origin installation. They are two
of the four owner acts on the release checklist in PROOF-REPORT.md.
