# Kingmaker 4.5.2 — Step 1, items 3 + 4 (app work)

Owner-ordered build, source-level deliverables. Nothing here is published or pushed;
the rf5-build trees were read, never modified; no `solomon/` path was touched.

| File | What it is |
|---|---|
| `swift/WorkflowFeed.swift` | Item 3 — job model + store: reads chats.json, the job inbox (record shape, /health), and the bar's live @@ghost hooks; spoken-selection matching. |
| `swift/WorkflowFeedView.swift` | Item 3 — the boxes, the feed panel, artifact previews, click + voice enlarge. |
| `swift/UIStoreMigration.swift` | Item 4 — the bar-side fix: migrating load, per-entry salvage with backup, projects restore, empty-overwrite guard. |
| `engine/lib/ui-store-migration.mjs` | Item 4 — the engine-start half of the same contract; the tested layer. |
| `patch/Kingmaker-452.patch` | The 11-hunk patch to the 4.5.1 `app/Kingmaker.swift` wiring both items in (verified: applies clean, result = `patch/Kingmaker.swift`). |
| `patch/Kingmaker.swift` | The full patched app file, as reference. |
| `test/ui-store-migration.test.mjs` | Item 4 proof: `node test/ui-store-migration.test.mjs` → 23 pass, 0 fail. |
| `test/fixtures/` | Stores shaped like the real pre-upgrade data (healthy, legacy-poisoned, envelope, probe-only, empty). |
| `INTEGRATION.md` | Where the app source lives, the integration points with evidence, the engine hook, known limits. |
| `MAC-SEAT-COMPILE-CHECKLIST.md` | Owner-run seat steps: typecheck, build, feed smoke, migration drill on a data-folder copy. |

Grades: item 3 — source-complete, seat-compile-pending. Item 4 — the migration
algorithm is fixture-proven (Node, 23/23); its Swift half is seat-compile-pending.
