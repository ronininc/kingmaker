# Solomon + Kingmaker on one 8GB Mac M3: an engineered condensation plan

Status: research + design proposal — **6 of 7 phases delivered** (see §3): measurement, the model pin, prod static-serve (no Vite), lazy route loading, the single-instance browser mutex, the heavy-job Ollama residency-release, and SQLite pragma tuning + the opt-in heap-cap mechanism are all real code. Every heavy job now goes through **one unified admission controller** (§6) that budgets the whole 8GB box. **Phase 6 (Kingmaker co-residence + Postgres→SQLite migration) is blocked outside this repo**: the Kingmaker backend is not in this repository. The only in-repo piece, the co-resident (Proof A) adapter of `governed-ks-channel.ts`, already exists. **Mesh offload is gone:** cross-device compute offload was removed in commit `bc2225b` ("Solomon is keyed to its device"). Every heavy job runs on this Mac, or is honestly serialized or held with `CONFIG_HOLD`; there is no peer to offload to. Measured backend boot RSS is down to **141 MB** (from a 218 MB Phase-1 baseline); concurrent Chromium is capped at one; a heavy local render frees the resident model first; SQLite memory is now explicitly bounded.

> **Correction (supersedes older text below).** Earlier revisions of this plan made *mesh-offload-by-default* (Lever 5, Phase 5) the main answer for heavy media. Commit `bc2225b` **removed** that path, and it is not coming back: Solomon is keyed to its own device (`tests/device-keyed-no-offload`). Where the rows and levers below still mention the mesh, read them as historical design context. The delivered replacement is §6's admission controller, which *sequences* heavy work on the one box instead of shipping it elsewhere.

Branch: `cloud/compute-condensation-plan`, based on `feature/oss-procurement-wave1`. No merge.

## 0. Scope and method

The task: run **full Solomon** and its **full, separate** counterpart **Kingmaker** in tandem, comfortably, on **one 8GB Mac M3**, with real compute headroom, until better hardware exists.

Constraints honored as given, and cross-checked against what the repo actually does today (not assumed):

- **One shared small local model, pinned at the launcher** (`qwen3:0.6b`, `think:false`). Loading two big models at once is the diagnosed root cause of voice lag/thrash — never do it.
- **Determinism + lazy data loading** instead of resident state.
- ~~**Mesh offload** of heavy media/motion/fabrication while rendering locally when no peer is available.~~ **Removed** (`bc2225b`): the unified admission controller (§6) budgets and sequences heavy work locally.
- **Kingmaker is a separate governed program** — never a merged brain — sharing only the same small runtime.
- **Local-first, zero-egress inference ladder**, NIM only when local genuinely can't do the job.

Every number below is either (a) read directly from repo code/config, cited by file:line, or (b) a clearly labeled field-observed baseline for a named runtime (Node.js, Electron, Chromium) that is **not** derived from this repo — the two are never blended into a single unexplained figure, and nothing here uses an unexplained multiplier. Where the repo doesn't yet contain a measured number (e.g. actual backend RSS), that is stated explicitly and Phase 1 below closes the gap with a real profiling proof instead of a guess standing in permanently for one.

## 1. Memory budget table

All figures MB unless noted. "CURRENT" = what `launcher.mjs` actually spawns today (dev-mode, both apps present, no coordination between them). "CONDENSED" = the target engineered state this plan drives toward.

| # | Component | CURRENT | CONDENSED | Basis |
|---|---|---|---|---|
| 1 | macOS + WindowServer + background daemons (idle) | ~2,560 MB | ~2,560 MB (not software-addressable) | Field-observed range for a lean 8GB Apple Silicon session (WindowServer, kernel_task, coreaudiod, Spotlight/iCloud daemons). **Not derived from this repo** — it's the informational floor every other row must fit under. See Hard Lines. |
| 2 | Node runtime(s) — process + dev-tooling baseline | ~765 MB across 6 processes: Solomon launcher (~45) + backend/tsx (~60) + Vite dev server (~280, esbuild/Rollup/chokidar/HMR); Kingmaker mirrors the same 3-process shape (~45+~55+~280) | ~165 MB across 3 processes: **one shared launcher/supervisor** (~50) + Solomon backend serving a prebuilt static bundle (~60) + Kingmaker backend serving its own prebuilt static bundle (~55). No Vite dev server in the steady-state path. | `launcher.mjs` spawns backend via `spawn(NPX,['tsx','src/index.ts'])` on :3001 and frontend via `spawn(NPM,['run','dev'])` on :5173 (`app/package.json:8` → `vite`) — confirmed live, not built. `server/src/index.ts:1592-1596` already serves a prebuilt bundle via `express.static(getFrontendDistPath())` — this path exists today and is simply unused by the dev launcher. Kingmaker's `launcher.mjs` is structurally the same file (same ports, same spawn pattern). |
| 3 | Model runtime + KV cache (Ollama) | Real risk of **2 resident models**: `qwen3:0.6b` (0.52 GB blob + 1.0 GB runtime/KV headroom ≈ 1.52 GB) *plus* a `general_reasoning`/`planning`/`quality_background`-tier model such as `qwen3:1.7b` or `qwen3.5:2b` (≈1.5–1.7 GB by the repo's own footprint formula) ≈ **3.1 GB** peak resident, + Ollama daemon (~80 MB) | **One** resident model, always: `qwen3:0.6b` pinned for every task kind ⇒ 0.52 GB blob + 1.0 GB headroom ≈ **1.52 GB** + daemon ~80 MB ≈ **1.6 GB**. A coder-tier model (`qwen2.5-coder:1.5b`) loads only during an active codegen burst, mutex-exclusive with the chat model — never both resident. | `server/src/runtime/sovereign-ollama-orchestrator.ts:41-86` — `OLLAMA_MODEL_CAPABILITY_REGISTRY` lists **different** preferred models per task (`voice_reflex` prefers `qwen3:0.6b`; `general_reasoning`/`planning`/`quality_background` prefer `qwen3:1.7b`/`qwen3.5:2b` first) — this is the literal dual-model risk the task doctrine names. `:163` `RUNTIME_OVERHEAD_GB = 1.0`. `ollama-local-provider.ts:273,278,327-328` (`think:false`, `keep_alive:'30m'`). `tests/apple-silicon-capacity/run.ts:9` (`qwen3:0.6b` sizeBytes `522_653_767`). |
| 4 | Solomon services (mounted route/module code, above the bare Node/Express baseline) | ~250–400 MB *(**Phase 1 MEASURED**: real backend process-tree RSS = **218 MB** on the 8GB M3, 7.6s boot-to-healthy, `scripts/solomon-memory-profile.mjs` — the whole backend incl. Node baseline is leaner than rows 2+4 combined estimated)*. 796 `.ts` files under `server/src`, 125 route modules all eager-`import`ed and mounted at boot. | ~150–250 MB steady-state. Defer the ~15–20 heaviest/least-hit routers (`fabrication.ts`, `digital-twins.ts`, `media-direction.ts`, `godot.ts`, `reality-*.ts`, `spatial.ts`, `dimos.ts`) to first-request lazy `import()`; keep the 6 storage-backed routes that are hit constantly eager. | `server/src/routes` = 125 files (`ls` count). Storage import-frequency check across `server/src/routes/*.ts`: hot = `evidence-runtime` (×8), `ledger` (×5), `file-catalog` (×5), `session-history` (×4), `tenants`/`memory` (×3); 10 storage modules have zero direct route imports (reached only via other runtime code). Figures are estimates pending Phase 1's real profile — flagged, not asserted as measured. |
| 5 | Kingmaker services | If run as today's fully standalone dev checkout: its own 258-file / 40-route backend, ~1/3 Solomon's file count and none of Solomon's heaviest deps ⇒ ~90–160 MB module weight | Same code, same per-process weight (~90–160 MB) — Kingmaker's *code* doesn't shrink under this plan (it must stay a separate program); the win is entirely in not duplicating the model runtime, browser engines, or a second DB server (rows 3, 6, 7). | `origin/Kingmaker` branch (orphan history, own checkout): `server/` = 258 files, `app/` = 48 files, `server/package.json` deps = `@anthropic-ai/sdk, @types/pg, cors, dotenv, express, mammoth, multer, openai, pdf-parse, pdfkit, pg, pg-mem` — notably **no** `playwright`/`patchright`/`@lancedb/lancedb`/`@duckdb/node-api`/`manifold-3d`. |
| 6 | SQLite / data layer | Solomon: 1 embedded SQLite db, WAL mode, `synchronous=FULL`, default `cache_size≈-2000` (~2 MB page cache), `mmap_size` unset (0/disabled) ⇒ ~10–30 MB engine footprint. Kingmaker: depends on `pg`+`pg-mem` — if backed by a real standalone Postgres server, that's a separate daemon, commonly 150–300 MB even lightly tuned. | Kingmaker migrates from Postgres onto the **same** `node:sqlite` embedded pattern Solomon already uses (its own `.db` file, same WAL/pragma discipline — governance isolation preserved, no shared file). Both DBs get an **explicit** bounded `PRAGMA mmap_size` (e.g. 64 MB) and `PRAGMA cache_size` (e.g. −8000 / 8 MB) instead of silent defaults ⇒ ~20–40 MB combined, no standalone Postgres process. | `server/src/storage/db.ts:135-139` — `PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000; PRAGMA wal_autocheckpoint=1000;` — `mmap_size`/`cache_size` are absent from the file (grep-confirmed). `db/sqlite/001_initial_schema.sql` is the only committed file (8,240 bytes; the runtime `.db` is generated, not committed). |
| 7 | Browser / login-portal | **Two** Chromium-driving deps installed (`playwright@1.61.1` **and** `patchright@1.61.1`, `server/package.json`), each launched on-demand headless (already lazy — good), but nothing stops both stacking concurrently: up to ~600 MB transient if a login-portal job and an evidence-screenshot job overlap. Electron desktop shell (`electron@41.5.0`, root `package.json` devDependency) embeds its **own** always-resident Chromium via `BrowserWindow`/`WebContentsView` whenever the app UI is open: ~180–260 MB fixed. | Standardize on **one** automation engine (Patchright, for the stealth properties login-portal connectors likely need — verify first, see Risks); drop the other from `server/package.json`. Wrap `chromium.launch()` in a repo-wide semaphore (same pattern as the existing `heavyEngineMutex`) so only one automation Chromium instance can ever exist at once ⇒ ≤~250 MB transient, 0 MB idle. Electron's UI Chromium is a **hard line** (see §4) — unchanged, ~180–260 MB whenever the desktop window is open. | `server/package.json`: `patchright 1.61.1` and `playwright 1.61.1` both listed. `server/src/runtime/playwright-browser-runtime.ts:117` — `chromium.launch({ headless: true })` called per-job (confirmed already lazy, not resident at idle). `desktop/main.mjs` (5,578 lines) — real `BrowserWindow`s at lines 1036/1625/3804, `app.whenReady()` at 5484. |
| 8 | Media / render pipelines (Blender / Godot / ffmpeg / ComfyUI-LTXV) | **0 MB idle** — Blender, Godot, ffmpeg and the ComfyUI/LTXV video worker are all spawned per-job subprocesses, none resident (already good practice). **Peak** during a job: Blender/Godot/ffmpeg renders are moderate (not measured here); ComfyUI+GGUF LTXV is the outlier — weights aren't committed (gitignored, `CONFIG_HOLD` until provisioned) so exact resident size can't be read from source, but the documented proof run shows it fits an 8GB ceiling with effectively **no** concurrent headroom left, and nothing today stops it running while the chat model or a browser job is also active. | ~~Route through the mesh router first~~ (mesh removed, `bc2225b`). **Delivered instead:** every Blender/Godot/ffmpeg/sd.cpp/LTX spawn is admitted through `heavy-job-admission.ts` (§6). Each job is budgeted against the whole box and serialized through the one heavy slot. The idle chat model is evicted first, and anything that can never fit gets an honest `CONFIG_HOLD`. Idle: still 0 MB. | `server/src/runtime/godot/godot-toolchain.ts` — real external Godot binary, fails closed (`CONFIG_HOLD`) if not installed, not bundled. `server/voice-sidecar/comfy_ltx_worker.py` — loads `ltxv-2b-0.9.8-distilled-q3_k_m.gguf` + `t5xxl_fp16-q4_0.gguf` + a VAE. `docs/SOLOMON_ENGINE_COMPLETION_SCOPE.md:33` — records a real 256×192×9 LTXV preview completing in 256.9s on an **8 GB Apple MPS worker**. `tests/apple-silicon-capacity/run.ts:16` — `heavyEngineMutex: ['LOCAL_MODEL','BLENDER','GODOT_IMPORT']` already serializes these against each other. |

**Totals**

- **CURRENT** (dev-mode, both apps present, worst-case-but-realistic — dual model risk live, both browser engines available, desktop UI open): 2,560 + 765 + 3,190 + 325 + 125 + 245 + 860 + 0 ≈ **8,070 MB (≈7.9 GB)** — effectively at the 8GB ceiling with zero headroom, which matches the reported real-world symptom (voice lag/thrash) rather than contradicting it.
- **CONDENSED, idle steady-state** (desktop UI open, no active browser/media job): 2,560 + 165 + 1,600 + 200 + 125 + 30 + 0 + 260 ≈ **4,940 MB (≈4.8 GB)** ⇒ **≈3.2 GB headroom** under 8GB for request-scoped heap growth, buffers, and burst compute.
- **CONDENSED, one active browser-automation burst**: +250 MB ⇒ ≈5,190 MB, still **≈2.9 GB headroom**.
- **CONDENSED, a local media job** (the only kind there is, with no mesh): the job's own peak is unchanged (same binaries, same weights), but it now goes through §6's budget. The idle chat model is evicted first, co-running work is counted, and a combination that would exceed 8192 MB is serialized or held. `tests/eight-gb-budget` proves this.

## 2. Condensation levers

| # | Lever | Expected saving | How |
|---|---|---|---|
| 1 | **Single shared model server, one pinned model** | ~1.5 GB peak (removes the dual-resident-model risk entirely) | Override `OLLAMA_MODEL_CAPABILITY_REGISTRY` (`sovereign-ollama-orchestrator.ts:38-87`) so every `OllamaTaskKind`'s first preferred model resolves to `qwen3:0.6b` on an 8GB host — the fit check (`modelFitsHost`, `hostModelBudgetGb`) already exists, this is a routing-table change plus a guard that refuses to load a second chat-tier model while one is resident. Kingmaker's client points at the same `http://localhost:11434` instead of running its own Ollama instance. |
| 2 | **Kill the Vite dev server in the always-on path; serve the prebuilt static bundle** | ~200–350 MB per app, minus 2 whole Node processes across both apps | `launcher.mjs`'s default/production profile runs `app` → `npm run build` once (or on source change) instead of `spawn(NPM,['run','dev'])`; `server/src/index.ts:1592-1596` already serves `frontendDist` via `express.static` — this is wiring, not new code. Keep live Vite dev available only behind an explicit `--dev` launcher flag. |
| 3 | **Lazy route/module loading** | ~100–150 MB steady-state | Convert the ~15–20 heaviest/least-hit routers (fabrication, digital-twins, media-direction, godot, reality-*, spatial, dimos) from eager `import`+`app.use` at boot into a thin `lazyRouter(loader)` wrapper that dynamic-`import()`s on first request; keep the 6 storage-hot routes eager. |
| 4 | **One browser-automation engine + a hard concurrency cap** | ~300–600 MB worst-case transient, one redundant Chromium download removed | Drop either `playwright` or `patchright` from `server/package.json` (verify which connectors need the stealth variant first — see Risks); wrap every `chromium.launch()` call site (`playwright-browser-runtime.ts`, `governed-browser-write-runtime.ts`, `evidence-screenshot-capture.ts`, `device-action-executor.ts`, `browser-device-actuator.ts`) behind one repo-wide semaphore, same shape as `heavyEngineMutex`. |
| 5 | ~~**Mesh-offload-by-default for heavy media/render/fabrication**~~ — **REMOVED** (`bc2225b`); superseded by §6's unified admission controller | (historical) Removes the multi-GB local transient spike for the common case | (historical design, no longer applicable) Route Blender/Godot/ComfyUI-LTXV jobs through `resolveCapabilityRoute()` (`device-tier-capability-router.ts`) → `routeCompute()`/`compute-mesh-dispatch.ts` (already wired this session, commit `9e2c78cb`) **before** falling back to the existing local `spawnSync` path; declare each job's `weight` in tier-budget units so a DESKTOP-tier (budget 8) 8GB box naturally offloads anything over budget. When LOCAL fallback *is* used, request an immediate Ollama unload (`keep_alive:0`) first, coordinated through the existing `heavyEngineMutex`, and reload the chat model after. |
| 6 | **Process co-residence for Kingmaker, not a merged brain** | Avoids a second model runtime and (optionally) a second machine, at zero governance cost | Run Kingmaker's backend as its own OS process on the same Mac, sharing only the one Ollama daemon. `governed-ks-channel.ts` (the production K↔S contract; it superseded the retired `kingmaker-mailbox.ts` on 2026-09-25) runs the same contract whether Kingmaker shares this box (Proof A, co-resident) or sits on another device (Proof B) — this plan exercises the co-resident adapter, not a new one. No shared memory, no shared code; the mailbox's allow-listed CONTROL verbs and sanitized ALERT path are unchanged. |
| 7 | **SQLite over Postgres for Kingmaker + explicit mmap/cache tuning** | ~150–300 MB (removes a standalone Postgres server process); modest, predictable gain from explicit page-cache bounds | Migrate Kingmaker's storage layer off `pg`/`pg-mem` onto the same `node:sqlite` pattern as `server/src/storage/db.ts` (its own `.db` file, same WAL discipline — tenant/governance isolation preserved by using a *separate* file, not a shared one). Add `PRAGMA mmap_size = 67108864` (64 MB) and `PRAGMA cache_size = -8000` (8 MB) to both DBs' init sequence instead of leaving SQLite's undocumented defaults in place. |
| 8 | **Streaming over buffering, hardened, not reinvented** | Prevents new spikes rather than removing an existing one | The desktop wake→VAD→STT→TTS chain is already documented as "STRICTLY serial" because concurrent loading starved the CPU (`packaged-speech-live-runners.mjs` comment) — extend that same discipline explicitly to file-based media I/O (`uploads.ts`, `evidence-screenshot-capture.ts`, the LTXV worker's frame writes): confirm each streams to disk rather than buffering a full payload in the Node heap. This is a verification/hardening pass on a lesson the team already learned for voice, not new architecture. |
| 9 | **Hard memory caps per process** | Converts a silent swap-inducing leak into a loud, fast failure | Launch both backend processes with `NODE_OPTIONS=--max-old-space-size=<bound>` (e.g. 512 MB Solomon, 256 MB Kingmaker) via `launcher.mjs`'s existing `spawn(..., { env })` call sites, so a leak/runaway request OOMs and restarts instead of pressuring the whole 8GB machine into swap. |

## 3. Phased implementation plan

**Phase 1 — Measure, then pin (no risky changes). ✅ DELIVERED.**
- **Measured.** `scripts/solomon-memory-profile.mjs` boots the backend exactly as `launcher.mjs` does (npx tsx `src/index.ts`, PORT, `--experimental-sqlite`), waits for `/api/health` steady-state, and reads the real process-tree RSS via `ps`. On the 8GB M3: **218 MB, 7.6s boot-to-healthy, under ceiling** — replacing the rows 2+4 estimate; reality is leaner. It fails loud rather than fabricate a number if the backend never reaches steady state. (Kingmaker's backend profiles the same way once co-located — pending.)
- **Pinned.** `selectOllamaModel` (`sovereign-ollama-orchestrator.ts`) now pins `qwen3:0.6b` as the sole resident chat model for every chat-tier task on ~≤8 GB hosts (host model-budget ≤ 4 GB) — auto-OFF on a larger host (reversible, zero code change), `SOLOMON_NO_MODEL_PIN=1` to disable, and **codegen exempt** (its coder model loads mutex-exclusive during a burst). Proven by `tests/ollama` OLL-PIN-1..4 (pinned / reversible / codegen-exempt / disable-escape); the existing codegen + `inference-ladder` + `model-first-routing` + `apple-silicon-capacity` suites all stay green. Honors the §5.4 capability-preservation invariant: no cut, reversible, hard tasks retained via the NIM ladder.

**Phase 2 — Kill the Vite dev server in steady state. ✅ DELIVERED.**
`launcher.mjs` now defaults to a PROD profile: it builds `app/` once (`ensureAppBuilt()`) and does **not** spawn `npm run dev`; the backend serves the prebuilt `app/dist` bundle at :3001 via the existing `express.static(getFrontendDistPath())` path. `--dev` (or `SOLOMON_DEV=1`) restores live Vite on :5173 for hot-reload; readiness + browser-open follow `UI_PORT` accordingly. **Proven:** the app bundle builds (4.4 MB `app/dist`), and a booted backend serves the real SPA (`<!DOCTYPE html>…id="root"`) at :3001 with no Vite process. **Measured saving:** the Vite dev server is **~56 MB idle** on this machine (leaner than the ~280 MB estimate in row 2 — Vite v8 uses Rolldown, not esbuild+rollup), plus its `npm` wrapper, removed entirely from the prod path. Mirroring this into Kingmaker's `launcher.mjs` + consolidating to one shared supervisor stays pending (needs Kingmaker co-located).

**Phase 3 — Lazy route loading. ✅ DELIVERED.**
`server/src/index.ts` gains a `lazyRouter(load, pick)` helper and **10 heavy/cold routers now lazy-mount** (fabrication, digital-twins, godot + godot-host, grounded-godot, spatial, dimos, reality-construct, reality-graph, media-direction): the module + its transitive deps are no longer imported at boot — they `dynamic-import()` on the **first request** to that path and cache thereafter; the eager middleware (auth/tier/json) still runs first, unchanged. **Measured:** backend boot RSS fell **218 MB → 141 MB (−77 MB)** — the heavy routers are simply not resident until used. **Verified:** the backend boots healthy, and a request to `/api/digital-twins` executes the lazily-loaded router (it reaches its own `tenantId is required` governance — proving the module loaded on demand, not at boot). No feature cut (§5.1): same routes, same behavior, only a one-time first-request load latency per cold route; fully reversible.

**Phase 4 — Browser engine consolidation + mutex. ✅ DELIVERED (mutex); engine-drop verified-and-deferred.**
- **Mutex.** New `server/src/runtime/browser-instance-mutex.ts` — a repo-wide FIFO semaphore (limit 1) with `launchWithSlot(launch)`; the slot releases when the browser/context emits `disconnected`/`close`, or after a 10-min safety timeout so a leaked browser can never deadlock the lane. **All 5 Chromium launch sites** now go through it: `playwright-browser-runtime.ts`, `browser-device-actuator.ts`, `governed-browser-write-runtime.ts`, and both `shopify-login-portal-connector.ts` persistent-context launches. Concurrent Chromium is capped at one (~600 MB transient → ~250 MB, 0 idle). **Verified:** backend boots clean, and the §5.2 gate passes — `login-form-detection` 18/18, `clover-write-lane` 10/10.
- **Engine-drop: verified, then deferred (the §5.2 outcome).** Confirmed the actual usage: `patchright` is the **stealth-preferred** engine only in `governed-browser-write-runtime.ts` (with a **playwright fallback** when patchright is absent); `playwright` serves the other three paths + that fallback. Both are `await import()`-ed **per job — never both resident** — so dropping one saves *disk*, not runtime memory, and would risk breaking either stealth-login (drop patchright) or general automation (drop playwright). Decision: **keep both** (the resolver already prevents a dual-resident cost; the mutex is what bounds concurrent memory). Standardizing every path onto the stealth-preferred resolver is a possible future refinement, not a memory lever.

**Phase 5 — Heavy media on the one box. ✅ residency-release DELIVERED; ✅ unified admission DELIVERED (§6); mesh offload REMOVED.**
- **Ollama unload around a forced-local heavy job — DELIVERED (the single-machine win).** New `releaseOllamaResidency()` in `ollama-local-provider.ts` lists the currently-loaded models (`/api/ps`) and unloads each (`keep_alive: 0`), freeing the resident ~1.5 GB so a heavy render doesn't compete with the model for the 8 GB ceiling; each reloads warm (~2.6 s) on the next inference. `renderWithGodot` (`godot-render-lane.ts`) calls it before the Godot spawn. It is **FAIL-SOFT** — a render can never fail because the courtesy could not be delivered — proven by `tests/ollama` OLL-P5 (20/20). The same one-line call extends mechanically to `godot-export-lane.ts` / Blender / ComfyUI.
- **Mesh offload — REMOVED, not deferred.** Commit `bc2225b` ripped out the cross-device compute-offload path (`compute-mesh-dispatch`, remote render execution). Solomon is keyed to its own device and runs each capability LOCAL, DEGRADE, or BLOCKED, never remote (`tests/device-keyed-no-offload`). Nothing in this plan waits on a peer any more.
- **Unified heavy-job admission — DELIVERED.** See §6. One door (`admitHeavyJob`) adds macOS + Electron + resident models + every running job and checks the sum against 8192 MB. It serializes through the heavy slot with live-lane priority and refuses honestly.

**Phase 6 — Kingmaker co-residence + storage migration. ⛔ BLOCKED OUTSIDE THIS REPO (except Proof A).**
The Kingmaker backend is **not in this repository**, so none of its three steps can be done or proven here:

- point Kingmaker's Ollama client at the shared `localhost:11434` endpoint;
- migrate its storage from `pg`/`pg-mem` to `node:sqlite`, mirroring `server/src/storage/db.ts`;
- profile its RSS.

The one in-repo piece exists: the **in-process (Proof A) adapter** in `governed-ks-channel.ts` runs the full sealed K↔S contract on one 8GB box. Once Kingmaker's process does co-reside, its RAM must be charged to this box's budget. Until it has its own ledger entry, §6 can only absorb it by raising the OS/Electron floor; that accounting is an open follow-up.

**Phase 7 — SQLite pragma tuning + hard memory caps. ✅ DELIVERED.**
- **SQLite pragmas.** `configureOperationalSqlite()` (`server/src/storage/db.ts`) — the single applier for the main DB *and* every isolated per-node/vault/connector store — now sets `PRAGMA cache_size = -8000` (~8 MiB page cache, pinned) and `PRAGMA mmap_size = 67108864` (64 MiB memory-mapped reads, file-backed not heap). Per-connection SQLite memory is now explicit and bounded instead of silent defaults. **Verified:** backend boots (a bad pragma would fail the DB init), and the DB-heavy suites stay green — `node-record-isolation` ALL CHECKS PASSED, `kingmaker-queue-join` 5/5.
- **Hard memory cap — opt-in mechanism, per §5.2.** `launcher.mjs` now passes `--max-old-space-size` to the backend `spawn()` **only when `SOLOMON_MAX_OLD_SPACE_MB` is set** (`BACKEND_NODE_OPTIONS`). Unset leaves V8's ~2 GB default → no new cap, **no regression**. This deliberately does **not** ship the plan's 512 MB value: the capability-preservation invariant §5.2 forbids a cap below a real workload's peak heap (it would OOM-restart a legitimate operation — a capability regression), so the value must first be **measured** under heavy workloads (extend `scripts/solomon-memory-profile.mjs` to report `process.memoryUsage().heapUsed`). The lever is wired and tunable; the number is gated on that proof, not imposed.

## 4. Risks and hard lines

- **Electron's own Chromium (~180–260 MB whenever the desktop UI is open) is a hard line.** It is not reducible without abandoning Electron for a non-Electron thin client, which is a far larger rearchitecture than a memory-condensation pass and is explicitly out of scope here.
- **macOS + WindowServer + background daemon overhead (~2.5 GB) is a hard line.** It is outside this codebase's control entirely — a budget-planning constant, not a lever.
- **Pinning one small model for every task kind is a real quality tradeoff, not only a memory one.** Codegen/verification/planning tasks that the registry currently prefers larger models for will measurably degrade on those paths. The mitigation (mutex-swap to a coder-tier model only during active codegen bursts) contains the *memory* cost but not the *latency* cost of a model swap — Ollama's own cold-load time is documented elsewhere in this codebase as "~2.6s" (`ollama-local-provider.ts:328` comment). A codegen-heavy workflow will feel slower under this plan, by design, in exchange for never risking dual-resident thrash. This tradeoff is accepted per the task's own doctrine, not hidden.
- **Local LTXV/ComfyUI video generation is barely usable even when it fits.** The one proven run took 256.9s for a 256×192×9 preview on an 8GB MPS worker. With mesh offload removed there is no peer path, and on a fully offline machine with no NIM, generative video remains technically possible and practically unusable. §6 admits the PREVIEW tier only once the chat model is evicted and nothing else heavy is running. It refuses a full-tier LTX outright with `CONFIG_HOLD`. This plan does not — and should not — claim otherwise: local LTXV stays a correctness/availability fallback, never a target user experience, on 8GB.
- **Two Chromium-driving deps exist today for a reason that needs verifying before either is removed.** Patchright's stealth properties likely protect specific connectors (`shopify-login-portal-connector.ts`, `clover-write-connector.ts`) from bot-detection that plain Playwright would trip. Removing the wrong one would silently break login automation; Phase 4 verifies via the existing test suite before any dependency is dropped.
- **`synchronous=FULL` in `server/src/storage/db.ts` is a deliberate existing decision, not touched by this plan.** The code's own comment explains WAL keeps readers moving while FULL is chosen over NORMAL deliberately. Weakening it would save some I/O overhead but reopens a durability tradeoff this codebase already made intentionally — out of scope for a memory-condensation pass.
- **Kingmaker's Postgres migration is the largest unverified assumption in this plan.** It's based on the `origin/Kingmaker` branch snapshot's dependency list (`pg`+`pg-mem`, no SQLite present), which may not reflect whichever Kingmaker branch is actually deployed in production. This should be re-validated against the real deployment target before Phase 6 is implemented, not assumed to still hold.

## 5. Capability-preservation invariant

This plan is bound by one rule that overrides every lever: **condensation removes duplication, deferral targets, and offload targets — never a capability.** Everything Solomon can do before this plan, it can do after. What may change is *quality*, *latency*, or *concurrency* on the local tier; what may not change is the set of things Solomon can do at all.

### 5.1 The no-cut guarantee (what is provably preserved)

| Surface | Preserved because |
|---|---|
| Every mounted route / API | Lazy loading defers *when* a router loads, never *whether* — first request loads it; the reality gate still counts all routes mounted. |
| Every connector | None are removed. The browser-engine consolidation keeps the *stealth* engine the login-portal connectors need (see 5.2), so login/OAuth reachability is unchanged. |
| Every skill / engine (Blender, Godot, CAD, video, codegen) | Admission (§6) changes *when* a heavy job runs: now, after the running job, or after the chat model is evicted. It never changes *whether* a job that fits the box runs. Only a job that can never fit on 8GB gets `CONFIG_HOLD`, the same honest outcome as before, now decided up front instead of by swap. |
| Every hard reasoning / codegen task | The small pinned model degrades local *quality*, but the inference ladder escalates what local can't do to NIM — so the task still completes. |

### 5.2 The two implementation guards (where "no cut" could silently drift)

"No feature cut" is a property of the *implementation*, not the design. Exactly two levers can clip ability if built carelessly, so each carries a hard gate:

- **Memory caps (Lever 9) must be sized above the measured working set.** A `--max-old-space-size` set below a legitimate heavy request's real heap turns a completable operation into an OOM-restart — a capability regression. **Gate:** the Phase 1 memory-budget proof must show every real workload (largest codegen, heaviest evidence render, largest ingestion) completes *under* the chosen cap, with margin. No cap ships for a process without that proof.
- **The retained browser engine must pass the connector login suite (Lever 4).** Patchright's stealth is what keeps bot-protected login portals (Shopify, Clover, …) reachable; dropping the wrong engine silently breaks login automation. **Gate:** `tests/login-form-detection` + `tests/clover-write-lane` (and the connector-landing-reachability proof, once its inbound-redirect egress false-positive is fixed) must pass with *only* the retained engine before the other is removed from `server/package.json`.

### 5.3 The verification gate (proof, not promise)

Each phase lands behind a **capability-preservation proof** that asserts the capability *surface* is undiminished in extent — same routes mounted, same connectors resolvable, same engines available, same skills invocable — before and after. It reuses the existing reality-gate / aggregate-gate machinery: a phase that shrinks the surface fails the gate and does not ship. Condensation is allowed to move memory; it is not allowed to reduce the count of things Solomon can do.

### 5.4 The one accepted tradeoff, named

The single deliberate degradation is **local model quality + model-swap latency** from pinning `qwen3:0.6b` (Lever 1). It is explicitly *not* a feature cut: the capability is retained via the NIM ladder for anything local can't do, and the lever is **reversible** — unpin the capability registry the moment better hardware exists and the larger local models return with zero code change. This is a dial the operator controls, not a door that closes.

## 6. Unified heavy-job admission controller (delivered)

Before this, four gates never talked to each other:

- the memory-pressure deferral window, which only the browser mutex and the Godot lane read;
- the heavy slot, which covered Ollama loads and some renders;
- the single-Chromium mutex, a separate lock, so Chromium could run at the same time as a render;
- the inference scheduler, whose live/background lanes sat in front of Ollama HTTP only.

About twenty spawn sites consulted none of them, including ffmpeg encodes, Godot exports, sd.cpp and the worker's Blender. Nothing added up the RAM use of the whole box.

`server/src/runtime/heavy-job-admission.ts` is the one door: `admitHeavyJob({ kind, estimatedMb, lane, owner })`. It runs these steps in order:

1. **Re-entrancy.** A path that already holds the heavy slot passes straight through with a no-op release. That happens when a conductor holds the slot and a leaf engine admits again. It never self-deadlocks.
2. **Pressure clearance.** The job waits a bounded time for the guardrail's deferral window to close. If it is still open, the result is `DEFERRED` (`MEMORY_PRESSURE_DEFERRED`) and nothing is launched.
3. **Browser lock (browser kinds only, when asked).** The lock is taken before the slot. `browser-instance-mutex.ts` uses the same order, so the two paths cannot deadlock.
4. **Budget planner (`planHeavyJobBudget`, pure).** The sum is OS floor + Electron + pinned resident models + the idle (evictable) model + every admitted job + this job, checked against physical RAM. The decision is one of:
   - `ADMIT`: it fits now.
   - `ADMIT_AFTER_EVICTION`: it fits once the idle model is evicted.
   - `SERIALIZE`: it fits alone, but not beside what is running.
   - `CONFIG_HOLD`: it can never fit, even alone. This is refused immediately and never queued.
5. **Heavy slot.** Some kinds always serialize through the one slot: renders, diffusion, sd.cpp and model loads (`ollama-model`, `coder-model`). Small kinds (`ffmpeg-encode`, `browser`) may run beside the current occupant, but only when both the budget and live free RAM show they fit. Otherwise they serialize through the slot as well.
6. **Budget wait.** A job can hold the slot and still not fit beside work that is already running. It then waits, for a bounded time, for the ledger to drain; if time runs out the result is `TIMEOUT`. If the plan still needs an eviction, the job evicts the idle model itself and checks that the eviction actually happened. It is never admitted on an unverified eviction.

Every admission is a **lease**. `release()` is idempotent, and a TTL watchdog force-releases a lease that was never released. A refusal is returned as a value with a reason: `DEFERRED`, `CONFIG_HOLD`, `TIMEOUT`, `SHED`, `CANCELLED` or `CAPACITY_HOLD`. These describe the machine's actual resources. The Kingmaker command-gate veto is still the only hard refusal.

**Heavy slot changes** (`heavy-slot-manager.ts`):

- New occupant kinds: `ffmpeg-encode` (450 MB), `browser` (250 MB), `coder-model` (2400 MB) and `sd-raster` (1700 MB).
- An optional injected pressure check, run when a job is queued and again when it is granted the slot.
- **Live-lane priority.** A live waiter jumps ahead of queued background waiters. A background waiter moves to the front after being jumped 3 times or after waiting 30 s, so background work always gets its turn. The job currently holding the slot is never interrupted.

**Inference coordination.** `ollama-local-provider.ts` now acquires the slot with `lane: heavySlotLaneForInference(priority)`. A live voice inference is therefore admitted ahead of queued background renders instead of waiting behind them (`tests/heavy-slot-live-lane`, LANE-10/12).

**Browser.** Every `launchWithSlot` registers as a `browser` job in the shared ledger. When it fits beside a render, it runs alongside. When it does not, its launch waits for the render; after launch it stays counted in the budget but gives the slot back.

**Coder-model residency** (`coder-model-residency.ts`):

- `planCoderModelResidency` reuses `planResidencyEviction`. It evicts the warm chat model before a coder load and restores it afterwards.
- `withCoderModelResidency(fn)` is the helper CodeGen adopts. It checks that the chat model is really gone before the coder loads.
- A 7b coder on 8GB gets `CONFIG_HOLD`.

**Documented floors** (calibratable through `SOLOMON_BUDGET_*_MB`):

| Item | MB |
|---|---|
| Physical RAM | 8192 |
| macOS floor | 2560 |
| Electron + Node server | 900 |
| Pinned voice stack: qwen3:0.6b reflex tier | 881 |
| Pinned voice stack: whisper-base STT | 300 |
| Pinned voice stack: piper TTS | 100 |
| **Baseline total** | **4741** |
| Warm chat model qwen2.5:3b (evictable) | 2356 |

**Proven scenario peaks** (`tests/eight-gb-budget`):

| Scenario | Result |
|---|---|
| Idle | 7097 MB |
| Blender video render | Chat model evicted first; peak 6941 MB |
| Voice turn on the reflex tier during a render | Fits |
| Chat model reload during a render | `SERIALIZE` |
| Codegen burst | Chat model evicted; peak 7097 MB |
| Codegen during a render | `SERIALIZE` |
| Render + browser + encode + second browser | Peak 7891 MB |
| A second encode on top of that | `SERIALIZE` |
| LTX preview | Peak 6541 MB, after eviction |
| LTX preview during a render | `SERIALIZE` |
| Full-tier LTX, 7b coder, Flux, CogVideoX | `CONFIG_HOLD` |

Two further checks never exceed 8192 MB: an exhaustive sweep of every 3-job combination (1458 of them) and a seeded 60-job burst run through the live door.

**Wired spawn sites.** Each of these now admits through the door:

- `godot-export-lane`
- `godot/godot-adapter`, which also covers `routes/godot.ts`, `render-mesh-local` and the worker's Godot
- `godot-city-flythrough`
- `hardware-video-encode`
- `native-video-effects`
- `video-delivery-upscaler`
- `video-quality-verifier`
- `open-gen/sdcpp-raster-lane`
- `render-asset-authoring`
- `evidence-screenshot-capture`
- `ingestion/media-evidence-extractor`
- `ingestion/quarantine-ingestion`
- `worker/sovereign-worker-service`

`tests/heavy-spawn-admission-guard` checks statically that every file spawning blender, ffmpeg, godot, sd or chromium is either admitted or on an allowlist. Every allowlist entry must carry a justification and must still apply.

**Open follow-ups** (each is named on that allowlist):

- **Off limits for this change:** `fabrication-toolchain.ts`, `codegen-core.ts` and `titan-media-production.ts`. Titan's renders already hold the slot.
- **`godot-render-lane.ts`:** already holds the slot and waits for pressure clearance. The ledger charges it as the slot's occupant.
- **`build-loop.ts`:** runs a synchronous Godot check and launches the game detached.
- **`engine-process-lifecycle.ts`:** supervises long-lived engines, not jobs.
- **Sovereign worker:** runs as its own process, so its ledger only covers that process.
- **Floors:** the figures above are field estimates. They still need calibrating on the real M3 with `scripts/solomon-memory-profile.mjs`.
