# W6 — Family Protection Extension

Extends Scripture Armor coverage to tethered family devices. Post-freeze
addition to the consolidated build, ordered 2026-10-30 (Robbie: "finish out
making the goddamn protection extension for devices in the family so that
the armor script actually applies to them").

- `DESIGN.md` — the design: five mechanisms, each reused from a proven part
  of the estate (self-seal custody, dock enrollment, owner-admin halt
  pattern, per-recipient seals, loader fail-closed discipline).
- `src/` — the mechanism: family registry (one signer pin, hash-chained
  ledger), enrollment + admission, apply packages, coverage receipts,
  revocation with epoch advance. Zero dependencies, Node stdlib only.
- `test/family-armor.test.mjs` — 14/14. Keys and seals in tests are
  watermarked fixtures; production signing/sealing are injected interfaces
  whose absence produces named halts (`AWAITING-OWNER-SIGNATURE`,
  `AWAITING-ARMOR-SEAL`), never silent skips.
- `WIRING-INVENTORY.md` — wired / not-wired, each gap with its reason.

Stop-lines honored in this build: no armor-covered folder inspected; no key
generated, rotated, re-pinned, or used outside test fixtures; no release
assembly; no deployment; no Solomon code imported.
