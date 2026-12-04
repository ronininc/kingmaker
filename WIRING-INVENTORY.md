# W6 — Family Protection Extension: wired / not-wired inventory

Estate rule: a tool is wired when it is registered with the brain's
tool-calling layer; everything else is named here with its reason — zero
silent omissions.

## Wired (in package: code + manifest entry + tests asserting behavior)
| Tool | Module | Tests |
|---|---|---|
| `family_registry_init` | `src/family-registry.mjs` | second-signer refusal; ledger chain verify |
| `family_validate_enrollment` | `src/enrollment.mjs` | private-field refusal; fingerprint-mismatch refusal |
| `family_admit` | `src/enrollment.mjs` | pairing-refusal; AWAITING-OWNER-SIGNATURE halt; signed activation; tamper failure |
| `family_apply_package` | `src/apply-package.mjs` | AWAITING-ARMOR-SEAL halt; RECIPIENT-MISMATCH; PIN failure; plan order |
| `family_record_receipt` | `src/apply-package.mjs` | round-trip coverage; package-mismatch refusal |
| `family_revoke` | `src/revocation.mjs` | epoch advance; package blocking; list halt/sign/verify |
| `family_status` | `src/apply-package.mjs` | gap list names active-but-uncovered devices |

Suite: `test/family-armor.test.mjs` — 14/14 (node --test, Node v24.22.1).

## Not wired (each with its reason)
| Item | Reason |
|---|---|
| Real installation-signer signing (admissions, revocation lists) | Key lifecycle = owner's fresh per-event tap (stop-line). Paths halt at `AWAITING-OWNER-SIGNATURE`; fixture signer serves tests only |
| Real Scripture Armor sealing of apply packages | Armor lane's act at assembly under owner tap; no armor-covered material was inspected or handled in this build (stop-line). Paths halt at `AWAITING-ARMOR-SEAL`; fixture sealer is a labelled non-crypto envelope |
| Device-side apply runner (loader + armor profile install on a real device) | Installer-lane surface at release assembly; this package emits the ordered plan as data |
| CRM dock enrollment binding (account↔device row) | CRM-side landing act (the dock staging tree names the same gap); this package consumes the pairing reference only — CRM lane is separately active and untouched |
| Revocation-list distribution channel | Dock relay carriage / CRM surface is a landing decision; the signed list artifact is built |
| Live registration in a running Kingmaker brain | No Kingmaker runtime on this VM (same wall as W2/W4); manifest in `src/index.mjs` is the registration artifact for the wiring pass |
