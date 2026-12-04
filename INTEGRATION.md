# INTEGRATION — Kingmaker 4.5.2 Step 1, items 3 + 4

Where everything slots in, and the evidence each choice stands on. Nothing in this
folder modifies the rf5-build trees or any `solomon/` path; the app patch is a diff
to apply to a build copy, and the engine module is a new file to add.

## Where the app source actually lives

- **The Mac app is ONE Swift file**: `app/Kingmaker.swift` (4,917 lines in 4.5.1) —
  AppKit, no SwiftUI: a menu-bar mark, the bar panel (`KingmakerBar`, a chat panel
  with a sidebar), and the AppDelegate that spawns the engine and reads its
  `@@ghost {json}` stdout lines. Identical bytes (md5 `ebfcf2f393a0cb4db66f6379423bf395`)
  in the shipped engine unit (`kingmaker-rf5-build/kingmaker-engine-linux-x64/engine/app/`)
  and in the signed-cut prep tree (`~/workspace/signed-cut-prep-451-2026-11-14/tree/app/`).
  `src-private/` carries no `app/` — the public/signed-cut tree is the app source of record.
- **Build wiring**: `app/bundle.json` declares `"swift": ["app/Kingmaker.swift"]` and the
  engine build reads it; `scripts/build-app.sh:15` compiles with a single-file swiftc line:
  `swiftc -O -o …/Kingmaker "$here/app/Kingmaker.swift" -framework AppKit -framework ApplicationServices -framework QuartzCore -framework ServiceManagement` (no `-parse-as-library`: the file's top-level `app.run()` is the entry point, so added files must contain **no `@main` and no top-level code** — all three new files comply).
- The Linux/Windows surface (`surface-src/surface/shell/`, Electron) is a different
  shell for the engine units; the owner's 4.5.1 defect and this surface are the Mac
  app's, so the feed is native Swift in the Mac app. The Electron shell is untouched.

## Item 3 — the lean workflow-box surface (`swift/WorkflowFeed.swift`, `swift/WorkflowFeedView.swift`)

### What the shell already uses to learn job state (the sources the feed reads)

| Source | Evidence | What the feed takes from it |
|---|---|---|
| `chats.json` (bar's store) | `Kingmaker.swift:820-826` — `~/Library/Application Support/sol-ghost/chats.json`, `[BarChat]` (id, title, at, lines), written by `saveChats()` | The durable job list: every bar turn **and** every inbox job becomes a chat (job-inbox.mjs header: a job "goes into the same typed-turn line the bar sends… the bar shows it"). Title = what was asked; `Kingmaker` lines = the answer. Polled by mtime (1 s timer). |
| Job inbox HTTP | `lib/job-inbox.mjs` + `docs/AUTOMATION-JOBS.md` — `GET /jobs/<id>` → `{id, state: queued\|running\|settling\|done, submittedMs, startedMs, endedMs, textSha256, answer[], barLog{from,to}}`; port in `<state>/job-inbox.json` (0600), `Authorization: Bearer <bar-link.key>`; `GET /health` → `{queued, running}` | The record of record for automation jobs: exact state, times, answer, bar.log evidence range, and (sibling fix) the artifact path — `WorkflowJobRecord` decodes `artifactPath` or `artifact.path`, both shapes. The inbox has **no list endpoint**, so the store fetches records for registered ids (`registerInboxJob`) and reads `/health` counts; everything else arrives via chats. |
| `@@ghost` lines | `Kingmaker.swift` AppDelegate `consume()` — `{state}`, `{said, requestId}`, `{turnComplete, requestId}`, `{image: {path}}` | Live state: the patch forwards turn start/complete and image paths into `WorkflowJobStore.note…`, so the open job's box ticks live and lands its image artifact the moment the engine shows one. |
| Artifacts | `lib/artifacts.mjs` shapes (`{name, path, kind, bytes, at, where}`; kinds image/video/audio/document) | The feed's preview kind sets mirror these extensions. A box previews ONLY an artifact the record or the live turn actually names — nothing is guessed by timestamp. |

### How it slots in (all in `patch/Kingmaker-452.patch`, 11 hunks)

1. `app/bundle.json`: `"swift": ["app/Kingmaker.swift", "app/WorkflowFeed.swift", "app/WorkflowFeedView.swift", "app/UIStoreMigration.swift"]`, and copy the three new files into `app/`.
2. `scripts/build-app.sh`: add the three files to the swiftc line (same frameworks; no new dependencies — Foundation + AppKit only).
3. Menu: right-click menu gains **Workflow Feed** (`showWorkflowFeed` → `WorkflowFeedUI.shared.show()`), beside "Show the Tour".
4. Live hooks (one line each): `dispatchTurn` → `noteTurnStarted`; `@@ghost turnComplete` → `noteTurnCompleted`; `@@ghost image` → `noteImage`.
5. Voice selection: `KingmakerBar.heard()` calls `WorkflowFeedUI.shared.selectSpoken(t)` after the noise check and before the line is treated as a turn. It consumes only `open/show …` selection phrases ("open job two", "show the first job", "open the invoice one") and **refuses decision words outright** (`yes/no/approve/cancel/send it/…` fall through to the bar's own gates) — picking a box is never an approval, mirroring the job inbox's propose-only rule.
6. The feed panel is its own `NSPanel`; the bar's layout code is untouched.

### The surface itself

- One box per job, newest first, in a scroll view over the bar's own `TopDownStack`.
- Box (collapsed): what was asked (2 lines), the state in plain words only —
  *Lined up — hasn't started yet / Working on it / Wrapping up / Done / Didn't land* —
  a live elapsed clock while the job runs (1 s store timer), and the artifact preview:
  image thumbnail, text snippet (first lines), or `name · size` for media/files.
- Box (clicked or voice-picked): the full answer, a larger artifact preview,
  Open / Show in Finder, and the `bar.log` byte-range evidence line when the record has one.
- Empty state is one plain sentence; there is no settings surface, no new persistence —
  the feed is a view over the stores above.

## Item 4 — the UI-store migration fix

### Root cause (from the code, matching the owner's receipt)

1. `KingmakerBar.loadChats()` was `(try? JSONDecoder().decode([BarChat].self, from: Data(contentsOf: chatsURL))) ?? []` — **any** failure returns `[]`: a missing file (true first install) and an undecodable file (an upgrade's whole history) are indistinguishable.
2. `BarChat` is strict Codable (id/title/at/lines required, `lines` exactly `[[String]]`). One legacy entry — missing title, a non-string line element, an envelope-shaped file, a torn write — fails the **whole array** decode.
3. The bar starts from `[]`; the first line of the first new chat calls `remember()` → `saveChats()`, which **atomically overwrites** `chats.json` with only the new chat. That is the receipt exactly: new empty store holding only the new chat, created at first start, while `bar.log`, `tasks/`, `methods/`, `second-brain/`, `connectors.json` — none of which pass through this load/save path — stayed intact.
4. Ruled out by evidence: the installer never touches `chats.json` (`installer/engine.sh` preserves `$DATA`, moving only `install.json` / `wake-word.txt` / knowledge sources / the receipt); the app is **not** sandboxed (no `com.apple.security.app-sandbox` in `app/Kingmaker.entitlements`), so `NSHomeDirectory()` is the real home in both builds; no Node code reads or writes `chats.json` (repo-wide grep: only `Kingmaker.swift`).
5. The workflow spaces: projects live in UserDefaults `km.projects` (empty projects exist **only** there) plus each chat's `project` field. Lose the chats and the spaces' membership goes with them; the fix restores the list as the union of both.

### The fix (two halves, one contract)

- **Engine half — `engine/lib/ui-store-migration.mjs`** (the tested layer): pure
  `strictCheck / salvageChats / mergeChats / harvestProjects` + `migrateUIStores({stateDir, probeDirs, existingProjects})`.
  At engine start it classifies every candidate store, merges by id (newest `at` wins),
  and — only when the canonical file is not already exactly the merged healthy result —
  first copies the original bytes to `chats.json.pre-migration-<stamp>.bak` (0600), then
  writes the repaired store (temp + rename, 0600). A store found only at a probe location
  is carried forward. A truly empty first install writes **no** `chats.json` (nothing is
  fabricated; the bar creates it on its first real chat, as before). Every run writes a
  receipt to `<state>/ui-store-migration.json`.
  **Hook** (in `lib/cli.mjs`, `cmdStart` — line 559 in the 4.5.1 tree — immediately after
  `mkdirSync(paths.logs, …)` at line 588, where the state dir is first guaranteed):
  ```js
  import { migrateUIStores } from './ui-store-migration.mjs';
  try {
    const m = migrateUIStores({ stateDir: paths.state });
    if (m.outcome !== 'healthy' && m.outcome !== 'fresh-install') log('ui_store_migration', { outcome: m.outcome, chats: m.chats ?? 0, backup: m.backup });
  } catch { /* a store migration never blocks the engine; the bar's half retries at load */ }
  ```
- **Bar half — `swift/UIStoreMigration.swift`** (same rules, for the bar's own load path):
  `loadChats()` replaces the one-liner (strict → carry; undecodable → backup, salvage
  per-entry, repair in place; probe dirs — the active-profile state dir — merged in);
  `restoredProjects(chats:)` returns defaults ∪ chat projects and the patch writes it
  back in `KingmakerBar.init`; `wouldDestroyHistory(writing:)` makes `saveChats()`
  refuse an empty-over-nonempty overwrite, with `noteIntentionalEmpty()` called by the
  two delete paths so an owner who really deletes every chat can still save empty.

### Known limits, stated plainly

- The Swift half is source-complete but **not compiled** (no `swiftc` on this VM — the
  same wall the 4.5.1 cut packet records). The algorithm it implements is the one the
  Node half proves against the fixtures; the seat checklist compiles both halves' Swift
  together and runs the fixture drill on a COPY of the real data folder.
- `WorkflowJobStore.noteTurnStarted`'s `asked` hint is best-effort (the composer field
  at dispatch time); the box's title comes from the chat itself on the next refresh.
- Jobs handed in while the app is closed leave no chat until the bar next runs — the
  inbox is in-memory (KEEP 200) by its own design; the feed inherits that limit.
