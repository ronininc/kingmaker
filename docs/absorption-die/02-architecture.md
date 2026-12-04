# Step 2 — Architecture: `kingmaker_binary_identify` in K Office

## Where it lives

- **Engine:** `lib/binary-identify.mjs` in this repo (K Office — Kingmaker's
  R&D floor). Pure Node, zero dependencies, in the tree's ESM style. The
  engine is a function over bytes: `identifyBinary(buffer, { name })` →
  result record. It does no I/O of its own.
- **Tool:** the same module exports the tool definition
  `BINARY_IDENTIFY_TOOL` (name `kingmaker_binary_identify`), registered in
  `lib/tools.mjs` `COMPANION_TOOLS` and answered by `dispatchTool`. The
  dispatch is the only place that touches the filesystem: it reads the one
  named local file (size-capped) and hands the bytes to the engine.
- **Brain-manifest entry:** the module exports
  `BINARY_IDENTIFY_BRAIN_ENTRY` — `{ name, capability: 'binary:identify',
  inputSchema }` in the exact shape `lib/brain-manifest.mjs`
  `buildBrainManifest` consumes. The capability is a read (`binary:identify`
  — never `*:execute`, which the office refuses on sight).

## Interface with REA intake

REA's lane (per `~/workspace/rea-eval/REPORT.md`) spends Ghidra time on an
unknown native binary before learning whether it is packed. The intake
contract this tool offers the lane is one call per candidate file, before
any engine is chosen:

```
kingmaker_binary_identify { path }  →  binary-identify record (03-design-record.md)
```

The lane reads three fields to route: `format.name` (which REA reader /
engine applies), `packed` (whether unpacking triage comes first), and
`detections` (compiler/linker provenance for the Evidence header). The call
is in-process-cheap (Step 5 measures it) next to REA's ~0.5 GB Node floor
and 60–160 s Ghidra cold starts.

## Data flow

```
caller (brain / CLI / REA intake)
  → dispatchTool('kingmaker_binary_identify', { path })
    → read file (refuse: missing, directory, > 512 MiB)
    → identifyBinary(bytes)          ← pure, bounded, fail-closed
      → magic dispatch: ELF | PE | Mach-O/fat | text | empty | unknown
      → format parse (headers, sections / load commands — all bounds-checked)
      → signature pass (authored set, Step 4) → detections[]
      → entropy summary
    → result record (JSON) returned as the tool's text content
```

No network, no subprocess, no execution of the target, no writes. The
target file is opened read-only, once.

## Wiring — what "registered" means here, exactly

Slice 2 left a named seam: `lib/brain-manifest.mjs` adopts a Kingmaker-
signed brain manifest into the office; writing entries into the host's TS
`BRAIN_TOOL_MANIFEST` (brain-tools.ts) is the host tree's edit, which this
repo does not carry. Within what this repo owns, the wiring is complete in
this pass:

1. The tool is in `COMPANION_TOOLS` — `lib/register.mjs` hands every
   companion tool to the host's tool-calling layer at companion load
   (`host.services.tools.register`, `host.expose` fallback). That is the
   registration path every K Office tool takes.
2. The brain-manifest entry is defined once, in the tool's home module,
   and a test proves a signed manifest carrying it adopts through the
   Phase 4 gate and flips the tool's Lane D inventory row
   (`brainToolInventory`) from NOT WIRED to wired, with the schema hash
   verified at adoption.
3. What remains outside this repo — Kingmaker publishing a production
   brain manifest that includes the entry, and the host-side TS manifest
   edit — is recorded in the activation draft as the owner's/host's act,
   not silently assumed done.
