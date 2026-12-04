# Activation record — `binary:identify` for REA intake (FINAL)

Status: **ACTIVATED 2026-10-29**, on the owner's order ("Activate
binary:identify for REA intake", 2026-10-29), with ONE named exception:
the production signed brain manifest (Act 2b) is blocked on a key act —
see below. Everything else in this record has been performed and proven.

## What activation means

`kingmaker_binary_identify` is a live intake tool: Kingmaker's brain can
call `binary:identify` on a candidate binary, and the REA lane's driver
calls it as intake step 0 — format → which reader/engine, `packed` →
unpacking triage before Ghidra time is spent, compiler/linker detections
→ the Evidence header.

## Act 1 — Merge (DONE)

Branch `absorption/die-intake` (`4d33117`) merged into the K Office main
line. The correct target was determined from the repo's own state: the
branch is a single commit on `54c4769`, which is the tip of
**`program-wave1`** (the line carrying the 113-test baseline; `main` does
not contain it). The merge is a fast-forward: program-wave1 now sits at
`4d33117`. Local only, nothing pushed.
Proof: `npm test` on the merged line — **122/122 pass**.

## Act 2a — Host adoption: BRAIN_TOOL_MANIFEST (DONE)

The host tree is the Kingmaker merged tree
(`~/workspace/kingmaker-4.4/work/merged-tree`); its brain tool-calling
layer is `solomon/server/src/runtime/brain-tools.ts`. Commit **`dd1cab3`**
on `program-wave2` (1 file, +63) adds:

- The `kingmaker_binary_identify` entry in `BRAIN_TOOL_MANIFEST` — same
  name, purpose, and schema as the companion's definition. The schema is
  byte-identical across the seam by construction and by measurement:
  `schemaHash` of the brain-side parameters and of the companion's
  `inputSchema` both equal
  `5482911e5e9d30ed125021c41eab41301dcf578772835d7277c133cf93f682d5`
  (computed with this repo's canonical `schemaHash`).
- An executor case that resolves the **installed add-on copy** through
  the add-on loader's own layout (`<addons root>/k-office/current.json`
  → `<version>/lib/binary-identify.mjs`, addons root from the host's
  state-dir rule: `KINGMAKER_STATE_DIR` / `SOL_GHOST_HOME` /
  `~/Library/Application Support/sol-ghost`, overridable via the bundle
  context's `addonsRoot`), lazy-loaded like the `kingmaker_office`
  executor and **fail-closed with a named error** when the add-on is not
  installed — never a silent gap, never a fabricated answer.
- A scoped typecheck of the edited file came back clean
  (`tsc --noEmit --skipLibCheck`, no errors in `brain-tools.ts`).

Proof (tsx harness over the real `buildBrainToolBundle`, add-on layout
staged from this repo's `lib/binary-identify.mjs`, `KINGMAKER_STATE_DIR`
pointing at it):

```
MANIFEST TOOLS: calculate, current_time, write_file, read_file, list_files, web_search, capability_skills_list, capability_skill_invoke, engine_route, kingmaker_office, kingmaker_binary_identify
EXECUTE kingmaker_binary_identify { path: "…/rea-eval/throttle-probe/corpus/dasd" } →
{"schema":"kingmaker.k-office/binary-identify/1","file":{"name":"dasd","size":4264304,"sha256":"917a00e28454c1fa88faab049e31063ba01eb774e993b6eb7baba3c897864249"},"status":"ok","format":{"name":"Mach-O FAT","bits":64,"endian":"big","arch":"x86-64 + ARM64","type":"executable"},"detections":[{"type":"converter","name":"lipo","basis":"multi-architecture fat header — fat binaries are assembled with Apple's lipo tool","confidence":"structural"}],"packed":false,…}
CALLS LOG: [{"name":"kingmaker_binary_identify","ok":true}]   (audit line emitted by the bundle)
Missing file → {"status":"refused","refusal":"not found: /nonexistent/nope.bin"}
Empty layout → "Tool kingmaker_binary_identify failed: Binary identify is not reachable from this turn (the K Office add-on is not installed in this layout)"
```

The returned SHA-256 matches the throttle probe's own recorded hash for
dasd (`917a00e2…`) — the brain called the real engine on the real bytes.

## Act 2b — Production signed brain manifest (BLOCKED — key act)

The office-side adoption (`lib/brain-manifest.mjs`) verifies against the
**pinned install cert** (`lib/ronin-install-cert-public.pem`). Only
public keys exist in any tree on this machine — verified by search: the
install-cert PRIVATE key never lives in a repo, by the design's own
statement ("in production Kingmaker signs on its side of the line").
Producing the production manifest therefore requires signing under that
key on the owner's side. Minting a substitute key was **not** done —
it would be a new signer identity, outside the activation order, and a
manifest signed under it would fail the pinned-cert verification anyway.

Prepared so the owner's act is a single step: **`brain-manifest-claims.json`**
(beside this record) — the full claims built by this repo's own
`buildBrainManifest`, declaring both companion tools
(`kingmaker_office` [office:read] and `kingmaker_binary_identify`
[binary:identify], canonical schema hashes computed by the builder).
The owner's act, on Kingmaker's side: replace the `installId` placeholder
with the office folder's recorded installId, sign the claims with
`signBrainManifest` under the install-cert key, and hand the envelope to
`adoptBrainManifest` for the office folder — the registry
(`brain-manifest.json`) and the ledger entry land together, or the
refusal is ledgered with its reason.

What does NOT wait on this act: the brain's callable path (Act 2a) is
live without it. What it gates: the office runner-gate surface (jobs
checked against the adopted manifest) and the `brain` row of
`brainToolInventory`, which — with no adopted manifest — still reads
"not wired on the brain-manifest surface", now with the reason stated
as this key act (the inventory text was refreshed in this pass; it
previously cited the host TS edit, which Act 2a has since landed).

## Act 3 — REA intake routing (DONE)

rea-eval commit **`f8b2b9c`** (master):

- `profiles/m3-8gb.env` and `profiles/m5pro-24gb.env`: the intake-step-0
  rule is written into both driver profiles — `kingmaker_binary_identify`
  is called on a native target BEFORE any REA tool; its record routes
  (format → lane, packed → unpacking triage first, detections → Evidence
  header). The profiles state plainly that the tool is a Kingmaker
  companion tool, not one of REA's 229, so the client allowlist gains it
  at zero REA schema tax.
- `bench/rea-bench.sh`: the OpenCode agent lane's fixed prompt now opens
  with the identify call and instructs the driver to open its report
  with the record and stop before Ghidra time when the target is packed.

## Proven / unproven, plainly

Proven: the merge (122/122); the host manifest carries the entry and the
bundle's tool-calling layer executes it against the installed add-on
layout, returning the real record, audit-logged (Act 2a proof above);
fail-closed behavior without the add-on; schema-hash parity across the
seam; the driver profiles and bench prompt carry the routing rule;
companion registration/dispatch (pre-existing, suite-covered).
Unproven: (1) a live driver run — OpenCode + local model on the Mac
executing an intake pass under the new prompt (the bench's agent lane is
optional and Mac-side; no OpenCode/model serving exists on this VM), and
(2) the production signed-manifest adoption (Act 2b, key act).
The REA bench's deterministic lanes are unaffected by the routing change
(the prompt change touches only the optional `--agent` lane).

## Follow-on (post-delivery, same day)

- The merged tree's own brain-tools suite was located and run against the edited manifest (`test/brain-tools-k-office.test.mjs`, the Slice 2 contract) — **1/1 pass, unregressed** by `dd1cab3`.
- A durable host-side test for this adoption was committed in the merged tree (commit `6279103`): `test/brain-tools-binary-identify.test.mjs` + `test/helpers/brain-tools-binary-identify-runner.mjs` (the tree's child-process pattern) — manifest adoption + schema parity, execution through `buildBrainToolBundle` against a staged add-on layout (contract-fixture engine; real-engine parity remains this repo's suite), and the no-add-on fail-closed refusal. Combined run: **3/3 pass**.
- Other `brain-tools.ts` copies exist under `kingmaker-engine-build/src-private/` and the `kingmaker-rf5-build/` package trees — build/package snapshots, not the canonical source; the adoption edit lives in the merged tree.

## Rollback

Remove the tool from `COMPANION_TOOLS`, revert the `brain-tools.ts`
adoption commit (`dd1cab3`), and drop the intake-step-0 sections from
the rea-eval profiles/prompt. An adopted brain manifest, once one
exists, is superseded by re-adoption without the entry. The tool keeps
no state, so there is nothing else to unwind.
