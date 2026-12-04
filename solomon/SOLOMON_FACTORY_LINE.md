# SOLOMON FACTORY LINE — standing agent roster + collision rule

The Solomon build runs as a **factory line**: a fixed set of stations, each owning a
**disjoint slice of the codebase**, run in parallel in isolated git worktrees, then
reviewed + merged by the line lead. This file is the source of truth for who owns what —
it is the no-collision rule, committed in-repo so every worktree carries it.

Concurrency is bounded by the line lead's review bandwidth (~4–6 code stations at once),
not a hard number of agents.

## Operating rules (every station obeys)

1. **No collisions.** A station edits ONLY files under its owned globs (below). If a job
   needs a file another station owns, it stops and flags the line lead — it does NOT edit
   across the boundary. New files go under the station's own area.
2. **Decision bias.** Make the call and commit. When you research, surface **at most 5
   candidate solutions** — never an exhaustive survey — then **pick one and proceed**. Do
   not deliberate or ask permission on reversible engineering choices. Only money /
   credential-entry / irreversible external actions stay gated to the operator.
3. **Isolated worktree.** Each station works in its own worktree and commits there.
4. **Prove your own edits.** tsc 0 (repo-pinned TS) + run the relevant tests green before
   claiming done. No fake PASS.
5. **Handoff on every run.** Before finishing, commit a handoff:
   `SOLOMON_<STATION>_HANDOFF_<YYYY-MM-DD>.md` — job received, changes (as a TABLE),
   what was verified, and what the next run of this station should pick up. (Follows the
   codex-handoff doctrine: read → receipt → prove-own-edits.)

## Stations

| Station | Domain | Owns (file globs) | Standing job |
|---|---|---|---|
| **S1 · Model & CodeGen** | local models, coding model, model licensing | `server/src/runtime/*coding*`, `*model-provider*`, `*model-selection*`, codegen config | keep code + reasoning models permissive-licensed and fast on Apple Silicon |
| **S2 · Browser & Connector** | governed browser lane, login portal, universal connector | `server/src/runtime/governed-browser-write-runtime.ts`, `server/src/connectors/login-portal-registry.ts`, `*connector*`, `*universal-connector*`, `structured-source-mapping.ts` | reliable governed automation of the operator's own logins + connector generation |
| **S3 · Voice & Speech** | STT/TTS/VAD, diarization, spoken shaping, status voice | `server/src/runtime/voice-*`, `server/src/runtime/personality/*`, `plain-system-status.ts`, `*diariz*`, `*speaker*` | hear + speak; isolate who is talking; concise, human voice |
| **S4 · Vision & Perception** | camera, on-device face/attention, active-speaker fusion | `app/src/dashboard/components/CameraGestureTargeting.tsx`, `app/src/dashboard/*camera*`, `*vision*`, `*perception*` | see the room, privacy-preserving; feed the visual half of active-speaker |
| **S5 · Surface, Vault & Governance** | evidence board, console UI shell, credential vault, gates | `app/src/dashboard/components/EvidenceStage.tsx`, `OperatorEvidenceBoard.tsx`, `app/src/App.tsx`, `server/src/storage/credentials-vault.ts`, `server/src/runtime/credential-*` | show verified truth to the operator + guard secrets, fail-closed |
| **S6 · Comms** | CRM-prioritized triage, morning briefing, read→ask→format→confirm→send loop | `server/src/runtime/comms-*` | surface what matters, plainly; never send a message without an explicit current confirmation |

Shared contracts (`contracts/types.ts` + mirror `app/src/lib/types.ts`) and `package.json`
are **append-only** for any station: add your line, never rewrite another's — the line lead
resolves the trivial additive merge.

## Line lead (the review + merge station — human-in-the-loop = Claude)

Not a worktree station. Reviews each branch (security spot-check → merge → run its tests
**in the merged tree**, because integration surfaces bugs isolation hides), resolves the
append-only merges, and keeps this manifest current.
