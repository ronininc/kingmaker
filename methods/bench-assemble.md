# bench-assemble

- **Name:** bench-assemble
- **Purpose:** Turn sourced parts (or a whole class unit) into a bench unit that matches its kit record exactly — hardware verified against the floor lines before any software touches it.
- **Version:** 0.1 (DRAFT — enters routing only after the prove-gate, per the method-file lifecycle)
- **Resource class:** local-only · hands-on bench work · hardware floor: the kit being built

## Preconditions

- The kit record exists under `kits/` and has been read (`kits/kits.json` → the kit's file). The kit record is the one representation of what this unit must be; parts on the bench that are not in the BOM do not go in the unit.
- A unit record has been opened in `ledger/units.jsonl` with the unit's serial (serial shape: `RB-<KIT>-<YYYYMMDD>-<SEQ>`, e.g. `RB-ORIGIN-FLOOR-20261028-001`) and `shipState: "on-bench"`.
- No part is substituted to a lower line to save money. A part that cannot meet the BOM spec line stops the assembly (Failure modes) — the floor is the floor.

## Inputs

- The kit record (`kits/<kit-id>.json`) — BOM lines, class, assembly notes.
- The physical parts / whole unit, with its manufacturer serial(s).
- The unit's ledger record (serial, kit id).

## Steps

1. **Verify identity.** Record the manufacturer serial(s) into the unit record. Photograph the label if the bench keeps photo receipts.
2. **Verify the BOM against the metal.** For each BOM line, check the physical spec:
   - Origin kits: CPU class (HS-class, 8 cores), RAM **32 GB DDR5 in dual-channel configuration** (both channels populated — a single-stick 32 GB config fails), iGPU class (780M or kit-equivalent), NVMe capacity (1 TB).
   - Tether kit: board RAM class (8 GB), storage capacity/endurance class, official-class PSU (wattage printed on the brick — a no-name brick fails), cooling present.
3. **Check the kit's hard lines.** Origin: active cooling present (fan) — a fanless unit fails regardless of other specs. Tether: case cooling present; PSU is the official class for the board.
4. **Assemble / configure.** Fit storage and any HATs (tether), seat RAM (origin, if expandable), cable power + Ethernet. Apply vendor firmware defaults; disable vendor telemetry/startup junk where the firmware allows — the unit's software life starts at provisioning, not at the vendor's cloud account. Never create a vendor account on a customer's unit.
5. **Power-on burn-in.** Boot to firmware/OS shell. Under a sustained load of at least 30 minutes: no thermal throttle flags, no undervoltage marks (tether boards log them — any mark fails the PSU), no fan failure, temperatures stable.
6. **Record the assembly result.** Unit record gains `assembly: { at, tech, bomVerified: true, burnIn: "pass", actualParts: [...] }` with the actual SKUs fitted (the class is the spec; the record carries what is really in the box).

## Verification

- BOM check is against the kit record's own spec lines, not memory: every line either verified on the metal or the assembly has failed.
- Dual-channel on origin kits is verified from firmware/OS reporting, not from the parts invoice.
- Burn-in evidence (duration, throttle/undervoltage result) is written into the unit record; "it seemed fine" is not a result.

## Outputs

- The assembled unit, labeled with its bench serial.
- The unit record updated (`assembly` block, `shipState: "assembled"`).
- Next method: `bench-provision`.

## Failure modes

- **Part below the BOM line** (16 GB RAM, fanless origin, bargain PSU): stop. The unit does not proceed under this kit id. Either source the correct part or close the unit record as `shipState: "rejected"` with the reason — never quietly build a lesser box under a kit's name.
- **Burn-in throttle/undervoltage:** swap the implicated part (PSU first on tether, cooling first on origin) and re-run step 5 once. A second failure rejects the unit.
- **Dead on arrival:** reject the unit record with the reason; a replacement starts a new serial.
