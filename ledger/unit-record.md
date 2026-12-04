# Unit ledger — the bench's one representation per physical unit

`units.jsonl` holds one JSON object per physical unit, appended as the unit moves through the
bench. A unit's line is updated by appending a new full record for that serial (the latest line
for a serial is the unit's current state; earlier lines are its history — the ledger is never
edited in place).

## Record shape — `ronin.hardware-bench/unit/1`

```json
{
  "schema": "ronin.hardware-bench/unit/1",
  "serial": "RB-ORIGIN-FLOOR-20261028-001",
  "kit": "origin-floor",
  "class": "origin",
  "manufacturerSerials": ["<vendor serial(s) as fitted>"],
  "shipState": "on-bench",
  "assembly":     { "at": "<ISO-8601>", "tech": "<name>", "bomVerified": true, "burnIn": "pass", "actualParts": ["<SKUs actually fitted>"] },
  "provisioning": { "at": "<ISO-8601>", "tech": "<name>", "method": "two-key | tether-enroll", "installSigned": true },
  "acceptance":   { "result": "pass | fail", "at": "<ISO-8601>", "file": "ledger/acceptance/<serial>.json" },
  "shipped":      { "at": "<ISO-8601>", "destination": "<family/install the unit joined>" }
}
```

Field rules:

- `serial` — bench serial, shape `RB-<KIT>-<YYYYMMDD>-<SEQ>` (kit id uppercased, hyphens kept).
  Assigned when the unit record opens (bench-assemble precondition); never reused, even for a
  rejected unit.
- `kit` — a kit id from `kits/kits.json`. `class` is copied from the kit record (`tether` |
  `origin`) so the ledger line stands alone.
- `shipState` — the unit's lifecycle, in order: `on-bench` → `assembled` → `provisioned` →
  `accepted` → `shipped`; `rejected` is terminal from any stage, with the reason appended to the
  record that carries it.
- `assembly` / `provisioning` / `acceptance` / `shipped` blocks are added as the methods
  (bench-assemble, bench-provision, bench-accept) complete. Absent block = that stage has not
  happened. An `acceptance` block exists for every attempt; a failed acceptance keeps its file
  (`acceptance.result: "fail"`) and a later pass appends a new record — history is not rewritten.
- No prices live in a unit record except actual sourced part costs in `assembly.actualParts`
  when the bench records them — cost facts, never sale prices.
