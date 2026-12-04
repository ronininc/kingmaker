# Retired code

This file lists orphaned code that was deleted from the tree, and for each one says what it held and where
that idea lives natively now.

**Recovery:** every path below is intact at commit `422715baff4cef1269f6ea676b6a9447b46284b2`, the parent of
the retirement commit on `build/native-extraction`. To restore a path:
`git checkout 422715baff4cef1269f6ea676b6a9447b46284b2 -- <path>`

Before deleting anything, we grepped all tracked files for references: root and `server/` `package.json`
scripts, `scripts/`, `.github/workflows/`, `desktop/` build scripts, the electron-builder `build.files` /
`extraResources` config in the root `package.json`, tsconfigs, tests, and docs links.

## Deleted

### `SOLOMON_PHASE_ZERO_OPERATOR_RUNTIME/` (21 files)

**What it held:** a frozen, nested copy of an early "customer runtime" snapshot. It contained:

- `server/src/index.ts`
- `routes/conversation.ts`
- `runtime/governed-voice-workflow.ts` (518 lines)
- `project-twin-runtime.ts`
- `solomon-voice-orchestration-runtime.ts`
- `storage/governed-conversation.ts`
- the app's `App.tsx`, `CorePromptInput.tsx`, `SolomonVoicePanel.tsx` and `lib/api.ts`
- its own package manifests and lockfiles
- a `tests/governed-voice-workflow` proof
- `docs/PRE_AUGUST_2_SCOPE_LOCK.md`

Nothing built or imported it. The copies were 2–10x smaller than the live files they were taken from.

**References found:** none to this directory. Three historical reports (`README-CUSTOMER.md`,
`SOLOMON_MASTER_PRODUCTIZATION_REPORT.md` and `SOLOMON_NATIVE_INSTALLER_REPORT.md`) contain absolute Windows
links of the form `/C:/Users/robbi/Documents/Playground/SOLOMON_PHASE_ZERO_OPERATOR_RUNTIME/SOLOMON_CUSTOMER_RUNTIME/<file>`.
Those links point at the original checkout root on another machine, and the files they name are not inside
this directory:

- `LAUNCH-SOLOMON-FIRST-RUN.bat`
- `START-SOLOMON.bat`
- `desktop/dist/Solomon-Setup-1.0.0.exe`

So they were already dead links, and deleting this directory does not change them.

**Where the idea lives now:**

| Retired file | Native home |
|---|---|
| voice workflow | `server/src/runtime/governed-voice-workflow.ts` |
| conversation turn logging (`logGovernedConversationTurn` → `appendLedger`) | `server/src/runtime/governed-conversation-service.ts` and `server/src/storage/ledger.ts` |
| project twin | `server/src/runtime/project-twin-runtime.ts` |
| voice orchestration | `server/src/runtime/solomon-voice-orchestration-runtime.ts` |
| conversation route | `server/src/routes/conversation.ts` |
| UI | `app/src/*` (for example `SolomonVoicePersonalitySettings.tsx`) |
| voice-workflow proof | `tests/governed-voice-self-gate` |
| August-2 scope-lock doctrine | superseded by `SOLOMON_NORTH_STAR_LOCK.md` |

### Repo-root `runtime/*.ts` (8 files)

**What they held:** early contract-first sketches, each 2–4 KB:

- `audit-runtime.ts`: an audit event and timeline builder
- `capability-runtime.ts`: capability READY/DEGRADED/ADVISORY/BLOCKED evaluation
- `codagen-engine.ts`: a CodaGen build plan and a vault-submission gate
- `desktop-worker-runtime.ts`: desktop worker task lifecycle
- `governed-lifecycle-runtime.ts`: lifecycle start, transition and block
- `intent-engine.ts`: intent classification wrapper
- `objective-engine.ts`: objective create and activate
- `vault-engine.ts`: vault review and contribution-law checks

**Why they were dead:** all eight imported `../contracts/{capability-manifest, intent-manifest, kingmaker-queue,
lifecycle-snapshot, lifecycle-stage, lifecycle-transitions, objective-registry, runtime-sovereignty,
vault-registry}`. None of those files exists in `contracts/`, so none of the eight could compile. No tsconfig,
script, test or packaging config included them.

**References found:** none. We searched for every filename and every `runtime/` path outside `server/`. The
only `runtime/` matches were packaged-staging paths such as `desktop/build/runtime` and `staged('runtime/…')`,
which are a different directory.

**Where the idea lives now:**

| Retired file | Native home |
|---|---|
| audit | `server/src/storage/ledger.ts` (hash-chained ledger) and the control-plane event bus |
| capability | `server/src/runtime/control-plane/permission-matrix.ts` and `server/src/runtime/capability-acquisition.ts` |
| codagen | `server/src/runtime/codegen-*` |
| desktop worker | `server/src/worker/sovereign-worker-service.ts` |
| lifecycle | `server/src/runtime/control-plane/state-machine.ts` and `server/src/runtime/control-plane/workflow-engine.ts` |
| intent | `server/src/intelligence/request-path-router.ts` and `server/src/intelligence/informational-engine.ts` |
| objective | `server/src/runtime/solomon-path-planner.ts` and `server/src/runtime/operating-pipeline-runtime.ts` |
| vault | `server/src/runtime/capability-vault.ts` |

## Kept on purpose

### `solomon_codex_daemon/`

This directory holds the Codex directive stack: `README.txt`, `solomon_codex_boot.txt`,
`solomon_codex_directive.txt`, `solomon_codex_mode.txt` and `example_directives.txt`.

We did **not** delete it because it is still referenced:

- The active skill `.claude/skills/codex-handoff/references/codex-dialect.md` decodes handoffs "when driven by
  this repo's `solomon_codex_daemon/` directive stack".
- The pack's own README tells the operator to keep it in the repo root so Codex can read it.

It is prompt text for an external agent, not code, and has no native equivalent to move into the spine. Retire
it only when the Codex workflow itself is retired, and update the skill reference at the same time.
