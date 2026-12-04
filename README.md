# Hardware Bench — Ronin Inc

The bench that builds, provisions, and proves the sellable Kingmaker hardware: tether nodes and
origin kits. A unit does not leave this bench on a spec sheet — it leaves on its own acceptance
record.

**Doctrine — Technical Sovereignty.** The origin installation is the family's server: it carries
the compute and the installation's ONE signer for every tethered device. Tether nodes are thin —
they display and relay; they never install separately and never hold the family. **K/S separation
holds on the metal:** Solomon never ships on this hardware class. The Solomon standard is the
Mac mini + DGX Spark class (Config A) or 2× DGX Spark (Config B), in
`~/workspace/solomon-box-pricing/PRICING-STUDY-V2.md` (recommended standard prices $26,500 /
$32,500) — cited here, never re-sold as a bench kit.

## Layout

- `kits/` — the sellable units as structured records. `kits.json` is the index; one file per kit
  (BOM, class label, assembly notes, cost basis). Source spec: `~/workspace/cheapest-system-spec.md`.
  - `tether-node` — Pi-class 8 GB thin node, sold ONLY tethered.
  - `origin-floor` — the floor origin: Ryzen 7 HS-class, **32 GB DDR5 dual-channel (hard floor)**,
    Radeon 780M, 1 TB NVMe, active cooling; ~$410–$550 street (checked 2026-10-28).
  - `origin-stretch` — the Strix Halo-class origin (upgrade axis; not priced in the floor spec).
- `methods/` — the bench protocol, in method-file lifecycle format:
  1. `bench-assemble.md` — parts → a unit matching its kit record (BOM verified on the metal, burn-in).
  2. `bench-provision.md` — the two-key install (Launcher device hash + one npm-command paste;
     download and sign in one process), Headscale control plane born at activation on the origin
     (program item 16), tether nodes enrolled to the origin under `mesh:join`.
  3. `bench-accept.md` — the exit gate: the fresh-install loop (download → install → read →
     replicate → ask → improve) passes on THIS unit, recorded per unit.
- `ledger/` — the bench's one representation per physical unit: `unit-record.md` (record spec:
  serial, kit, acceptance result, ship state), `units.jsonl` (the append-only unit ledger),
  `acceptance/` (one acceptance file per unit per attempt).
- `listings/` — marketplace product-record drafts in the K Office record shape, one per kit.
  `price` is null everywhere — pricing is OWNER-SET; the spec's street range appears only as a
  labeled cost basis, never as a sale price.
- `test/` — `npm test` validates every record against the bench's rules (completeness, class
  labels, Solomon flags, no sale prices, protocol contents).

## Honest limits of this build

- **Nothing is sourced or ordered.** No purchases were made, no vendor accounts exist, no quotes
  were requested. Recorded prices are the floor spec's public street checks (2026-10-28) and are
  marked re-verify-before-listing; the tether and stretch kits carry no recorded prices at all
  rather than invented ones.
- **The kits are records and a protocol, not inventory.** The first physical unit opens the first
  line in `units.jsonl`.
- Prices are owner-set. Nothing in this repo can sell until Robbie prices it.
