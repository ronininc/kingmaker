# W6 — Family Protection Extension: design

**The gap (Robbie, 2026-10-30):** devices join the family — tethered to the
origin installation, paired through the CRM, carrying the origin's compute —
but Scripture Armor never actually gets applied TO them. The origin is
armored; the family is not. "Finish out making the protection extension for
devices in the family so that the armor script actually applies to them."

**The doctrine it serves (2026-10-26, Technical Sovereignty):** one signer
per installation; devices do not install separately, they join the family
under the origin; per-device keys/enrollment under that one signer. And the
standing rule with no exceptions (2026-10-29): everything, no matter how
small, under Scripture Armor protection.

## Shape: five mechanisms, each reused from a proven part of the estate

Nothing here invents a new cryptographic shape. Each mechanism is the
family-device application of something already built and proven elsewhere
in the estate:

| Mechanism | Reused from | What it already proved |
|---|---|---|
| Device identity minted on-device; private half never leaves | Kingmaker 4.4 armor self-seal (first boot mints `identity.json`, 0600, re-seals escrow to it) | per-device custody works; later boots run on device custody only |
| Enrollment request = public identity + fingerprint only | W1 report schema (payload-shaped fields refused) | refusing private-shaped data at the boundary is enforceable in code |
| Admission requires a CRM pairing reference | Dock substrate (`dock_registry`, DOCK_ENROLLMENT_SEAM: no row → hello refused `DOCK_NOT_ENROLLED`; "there is no self-enrollment") | pairing is an admin/CRM act; the hub never self-admits |
| Admission halts unsigned | Owner-admin mint (`AWAITING-OWNER-SIGNATURE` marker verifies as nothing; production issuer is the owner's act) | the halt-at-the-key-step pattern is the estate's norm |
| Apply package sealed TO the one device's identity | F-03 sealed armor part + `ronin.install-command/1` sealed command + Discord ArmorScript per-recipient seals ("no shared member key") | per-recipient sealing with in-memory unseal at the destination is the house pattern |
| Device-side apply plan | Armor loader discipline (verify signer pin → verify → unseal in memory; fail-closed PIN/SIGNATURE/RECIPIENT/MISSING) | the checks and their order already exist in production shape |
| Revocation list, epoch-advance | Family registry ledger discipline (W2/W5 append-only, hash-chained) | state changes are auditable and tamper-evident |

## The flows

### Join (device → family member)
1. On the device, the family-join surface (tethering client / Launcher
   family flow at assembly) mints the device's armor identity locally.
2. The device sends an **enrollment request** (`enrollment.mjs`): display
   name, platform, public identity, identity fingerprint (= SHA-256 of the
   public identity — the module re-derives and refuses a mismatch), and a
   **pairing reference** (dockId + installationId) that must correspond to
   a CRM dock enrollment record. Private-shaped fields are refused by name.
3. The origin builds the **admission record** (`ronin.family-admission/1`)
   naming the installation, the pinned signer fingerprint, the device, and
   the current family epoch — and **halts**: admission takes effect only
   when the installation signer signs it. That signature is the owner's
   tap. Unsigned, the device stays `pending` and the marker verifies as
   nothing.
4. Signed → device state `active`, ledger event `device-admitted`.

### Apply (origin → armor on the device)
1. The origin builds an **apply-package manifest** (`ronin.family-armor/1`):
   the armor parts (name + SHA-256 + size each, so a swapped part shows
   before any seal opens) and the **family protection policy** (profile,
   covered set, epoch-bound, signer-pin required) — addressed to exactly
   one device's identity fingerprint, at the current epoch.
2. **Halt**: sealing the payload to that identity is Scripture Armor's own
   operation, run by the armor lane at assembly under the owner's tap.
   Without an injected sealer the package stops at `AWAITING-ARMOR-SEAL`,
   manifest in hand.
3. The device runner executes the **apply plan**: verify signer pin →
   verify admission → unseal in memory → install the armor profile →
   emit a coverage receipt.
4. The origin records the receipt only if it matches the exact package it
   issued, at the issued epoch, from an active device → device coverage =
   `applied` at that epoch. `familyStatus` reports any **active device
   behind the current epoch as a gap** — the board can never silently show
   a family as covered when a member is not.

### Revoke (device leaves)
1. `revokeDevice` marks the device `revoked` and **advances the family
   epoch** — packages minted afterwards are visibly later than anything
   the revoked device holds.
2. The **revocation list** (`ronin.family-revocations/1`) is the artifact
   the CRM dock hub and sibling devices consume; publishing it **halts at
   signing** (owner's tap), unsigned it verifies as nothing.
3. Every consumer path runs the fail-closed usability check first:
   revoked/unknown/not-active devices get no admissions, no packages, no
   receipts.
4. **Named limit:** revocation is forward-looking. It cannot un-seal
   material already on the device. The CRM-side counterpart (deleting the
   device's `dock_registry` row / binding) is a CRM act at landing, noted
   in the inventory — this package defines the contract, not the Worker's
   tables.

## Key boundaries (what this code never holds)
- **No key material, ever.** The registry stores public identities and
  fingerprints. Device private halves are born and stay on devices; the
  installation signer's private half is the owner's, used only at his tap.
- **No armor internals.** The seal is Armor's own hybrid stack, invoked by
  injection at assembly. This package defines records, state, targeting,
  epochs, and halts — the mechanism around the seal, never a re-make of it.
- **K/S separation intact.** Armor is the one sanctioned bridge; this
  package is Kingmaker-side and imports nothing from any Solomon tree.

## What assembly still owes (named, not hidden)
1. The device-side runner that executes the apply plan against the real
   armor loader on each platform (installer lane).
2. Injection of the real signer (owner tap) and the real armor sealer.
3. The account↔device binding where the CRM persists it (the dock
   enrollment seam's own table — the staging tree named this same gap).
4. Revocation-list distribution: dock relay carriage (sealed frames exist;
   the list becomes one more frame kind) or CRM status surface.
5. Live tool registration in the wiring pass (manifest in `src/index.mjs`
   is ready; no brain on this VM registers it).
