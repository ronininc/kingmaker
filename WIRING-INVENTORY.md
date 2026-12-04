# W2 Wiring Inventory — wired / not-wired, zero silent omissions

Tool manifest: `tools-manifest.json` (format kingmaker-tool-manifest/1) —
name, purpose, parameter schema, and returns for every tool below.
Entrypoint: `node src/cli.mjs --root <data-dir> <tool> [args]`.

| Tool | Status | Wired to |
|---|---|---|
| submit_md | WIRED | SafeBox.submitMd → quarantine chamber + ledger `submitted` event. Exercised in the suite (36 checks) and the CLI e2e run. |
| inspect_report | WIRED | SafeBox.inspect / SafeBox.inspectReport → inspect.mjs battery → canonical verdict record in reports/ + ledger `inspected` event. |
| admit | WIRED | SafeBox.admit → re-inspect at the gate → library landing (method) / sealed task package (brief) / refuse-disposition, quarantine raw destroyed, ledger `admitted`/`refused` event. |
| library_list | WIRED | SafeBox.libraryList → method names + provenance sidecars only. |

## Not wired (named, with reason)

| Surface | Status | Reason |
|---|---|---|
| Kingmaker brain tool-calling layer (live) | NOT WIRED | No Kingmaker runtime on this VM to register against; the manifest is the registration artifact, in the same shape W3/the CRM wiring package uses. Registration lands with the consolidated release assembly. |
| Executor for sealed task packages | NOT WIRED — out of scope by spec | W2's deliverable boundary is the sealed task package. Execution with local weights is W1/conductor territory. |
| Scripture Armor sealing of the library at rest | NOT WIRED | The box mirrors armor's inspect-then-admit discipline in code; wrapping admitted files in armor packages is the installer's REA-inspect lane at release assembly. Intake dirs are 0700, files 0600 in the interim. Never read inside ~/.scripture-armor during this build. |
| Cloud-brain transport (how an MD arrives from a cloud brain) | NOT WIRED | Transport-agnostic by design: whatever delivers the file, it enters only via submit_md. No network code exists in this module. |
