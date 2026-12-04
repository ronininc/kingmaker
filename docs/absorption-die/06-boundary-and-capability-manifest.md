# Governance — boundary entry + capability manifest: `kingmaker_binary_identify`

In the claude-ads style the belt prescribes: capabilities declared,
approval gates named, rollback possible, every invocation's logging stated.

## Capability manifest entry

```jsonc
{
  "name": "kingmaker_binary_identify",
  "capability": "binary:identify",
  "kind": "read-only analysis",
  "description": "Identify one local binary file: format, architecture, compiler/linker provenance, packer — deterministically, from the file's own bytes. Never executes the target.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "path": { "type": "string", "description": "Absolute or working-directory-relative path of the local file to identify." }
    },
    "required": ["path"],
    "additionalProperties": false
  },
  "annotations": { "readOnlyHint": true, "openWorldHint": false },
  "engine": "lib/binary-identify.mjs (identifyBinary)",
  "registry": "lib/tools.mjs COMPANION_TOOLS; brain entry: BINARY_IDENTIFY_BRAIN_ENTRY"
}
```

## Boundary entry

- **Allowed commands:** the single tool call `kingmaker_binary_identify`
  with `{ path }`. No shell, no subprocess, no other verb exists on this
  surface.
- **Allowed targets:** local regular files only, named one at a time by the
  caller. Refused: directories, missing paths, files over 512 MiB (stated
  refusal, never a partial read). The target is opened read-only and is
  **never executed, loaded, or modified** — identification is byte
  inspection only.
- **Network:** none. The engine and the dispatch make no network calls,
  spawn no processes, and write no files.
- **What needs the owner tap:** activation for REA intake (the activation
  record draft, 08); any widening of this boundary (directory scans, new
  formats' signature sets, raising the size cap); and Kingmaker publishing
  a production brain manifest that adopts `binary:identify`.
- **Invocation logging:** calls arrive through the companion's dispatch
  (`lib/tools.mjs dispatchTool`), the same surface the host's tool-calling
  layer logs; the engine itself keeps no state and writes no log (it is a
  pure function — its result record, which includes the target's SHA-256,
  is the caller's receipt).
- **Rollback:** remove the tool from `COMPANION_TOOLS` (one line) and the
  capability stops existing for the office; an adopted brain manifest is
  superseded by re-adoption without the entry (`adoptBrainManifest`
  replaces the registry wholesale). No state on disk to unwind — the tool
  never wrote any.
