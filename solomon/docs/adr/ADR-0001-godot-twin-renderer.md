# ADR-0001 — Godot as the Solomon Twin Renderer

Status: Accepted (vertical-slice implemented and proven)
Date: 2026-07-13

## Context

Solomon needs a real, governed renderer for Digital Twins and evidence
workspaces, a bounded simulation runtime, and a deterministic media/creative
substrate. Solomon remains local-first, governed, audit-backed, Digital-Twin-first,
evidence-aware, proof-gated, and truthful about live/simulated/planned/blocked/
degraded/config-held states.

## Decision

Integrate **Godot Engine (pinned 4.7.stable, major 4, min minor 3)** as the
**Solomon Twin Renderer** — a *bounded* visualization/simulation engine invoked
as a separate process behind a governed adapter.

### Godot's bounded role
Godot renders derived visualizations, runs bounded simulations, and produces
media. It is **NOT** Solomon's reasoning authority, evidence store, source of
truth, audit ledger, engineering-certification tool, or autonomous execution
authority. A Godot result proves only what actually happened: *the declared
input, scene version, runtime configuration, and engine version produced the
declared artifact.* No promotion of a simulated/derived artifact to verified
evidence, physical validation, or deployment/manufacturing readiness.

### Process boundary and transport
```
Solomon Runtime → validated request → Godot Adapter Service
  → arg-array process invocation (no shell) → pinned Godot runtime
  → artifacts + result manifest → Artifact Ingestion (independent hash verify)
  → Project Twin + EvidencePacket refs + Audit Ledger
```
Transport is the filesystem: the adapter writes a canonical `request.json` into
an isolated, confined run directory and sets `SOLOMON_REQUEST` / `SOLOMON_OUT` /
`SOLOMON_RUN_ID`. Godot writes `overview.png`, per-anchor focus PNGs, and
`result.json`. The adapter re-reads and **independently verifies** them.

### Schemas
Canonical JSON Schema in `contracts/godot-twin-renderer/{render-request,render-result}.schema.json`.
The server boundary (`server/src/runtime/godot/godot-contract.ts`) and the Godot
boundary (`godot/solomon-twin-renderer/scripts/contract_validator.gd`) enforce
the same rules. Shared authority enum lives in `server/src/runtime/godot/authority.ts`.

### Artifact-storage boundary
Artifacts live under a governed, gitignored root (`data/runtime/godot/<tenant>/<runId>/`,
override `SOLOMON_GODOT_ARTIFACT_ROOT`). Clients receive governed `godot://<runId>/<filename>`
references and redacted metadata — **never absolute host paths**.

### Runtime discovery
`getGodotToolchainReport()` resolves the executable (`SOLOMON_GODOT_BIN` override
→ pinned candidates), **invokes `--version`**, checks the parsed version against
the pin, and reports a truthful status: `AVAILABLE | DEGRADED | CONFIG_HOLD |
UNAVAILABLE | VERSION_MISMATCH | FAILED_VALIDATION`. Availability is never claimed
from configuration alone.

### Security model
Arg-array spawn (no shell strings from request data), no user-controlled Godot
flags, network off (`governance.networkAccess: DENIED`), confined run dir, safe
filename allowlist, path-traversal + remote-scheme rejection, payload/object/anchor
caps, output-size caps, timeout + child-process kill, no provider token, no secret
logging. Godot never receives arbitrary GDScript or executable paths from a request.

### Deterministic rendering
Fixed resolution (adapter passes `--resolution`), fixed scene template, static
(non-animated) evidence workspace, stable object/anchor ordering. Proofs verify
manifest structure, artifact existence, dimensions, and **independent SHA-256**
— not fragile cross-GPU pixel equality.

### Degraded-mode behavior
Godot `--headless` uses a null renderer that cannot capture images; real capture
requires a GPU/windowing session. On such hosts capture degrades to `MANIFEST_ONLY`
or `STATIC_EVIDENCE_CARDS`. If Godot is unavailable the run is `BLOCKED`/`CONFIG_HOLD`
— never a fake success.

### Failure and timeout behavior
The adapter fails closed at every step. A run is `COMPLETED` only when Godot
exited cleanly, the manifest is valid, every artifact exists, and every hash
matches; otherwise `FAILED`/`TIMED_OUT`/`BLOCKED`/`DEGRADED`.

### Engine-version pinning, plugin, upgrade policy
Pinned in `contracts/godot-twin-renderer/toolchain.json`. **No third-party Godot
plugin** in the first vertical slice. Upgrades bump the pin and re-run the full
proof.

## Consequences

- A real, verifiable render path exists today (proven: `npm run solomon:godot:full-proof`).
- Determinism and cross-GPU image equality are explicitly out of scope for proof
  gates; structural + hash verification is used instead.
- Persistence is currently filesystem-backed (run index + `run.json`); a
  SQLite-backed store and full Decision Console UI are follow-up work.

## Alternatives rejected

- Embedding the Solomon backend inside Godot (rejected: violates the boundary,
  expands attack surface, makes Godot a source of truth).
- HTML/screenshot fakes or pre-generated artifacts (rejected: prohibited by
  doctrine — proof must fail if Godot did not execute).
