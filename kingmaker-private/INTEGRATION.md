# Module reader — integration points

The reader is built and proven in-tree: `lib/module-reader.mjs` (zero dependencies beyond `node:`
builtins), the Data Sets surface logic in `lib/brain-library-datasets.mjs`, tests at
`test/module-reader.test.mjs` + `test/brain-library-datasets.test.mjs` (both picked up by `npm test`),
fixtures at `test/fixtures/module-reader/`. Nothing in the existing tree was modified. What remains to
wire it into the live app and the Launcher:

## Corrected premise (owner, 2026-11-04 20:35 MST)

The Brain Library is **proprietary but FREE** — not paid, and there is no paid-entitlement gating
anywhere in this build. Proprietary status exists to prevent **exposure** ("that's how people take it
down"): anything streamed to an install is exposed to whoever runs that install. That — not access
control, not payment — is why the manifest `audience` field defaults to `owner` for proprietary
reasoning modules/methods, and why owner items are not listed or shipped to other installs by default.
The reader and the Data Sets surface model **no payment or entitlement check**; do not add one.

## The loop this serves (target architecture, owner 2026-11-04 20:40 MST)

The reader is one station in Kingmaker's intended execution loop — recorded here, not built here:

1. A person asks Kingmaker to do something.
2. Kingmaker takes the request out to the internet with SEO/AEO-style search and finds the details.
3. It comes back and picks the correct **method files** from the MemPalace in the brain repo (this
   reader's selection), along with the correct **weights** via the weights hunter.
4. It executes the task as efficiently as possible on the user's machine.
5. Prep-work sections run **in parallel** if the machine can handle it, otherwise scoped down to
   **sequential** by machine capacity (the class's `concurrent`).
6. A clock in the display shows the ETA — knowable because the catalog holds measured bench speeds
   per pick per class.
7. Kingmaker builds the framework for itself, so it must be able to **read what it builds**: method
   files it produces enter the library and are consumed by this same reader.

`buildPlan()` is shaped for exactly this loop: it returns the selected method as an action plan
(ordered steps), the class's weights picks with bench speeds and pins, per-section token costs and
timing estimates, and the staging decision (parallel vs sequential) with the ETA both ways — the
input an executor stages from and an honest clock displays. Steps 2, 4 and 7 (search, execution,
self-authored methods) are downstream builds, not this one.

## 1. The catalog: `lib/brain-library.mjs`

- **`buildLibrary({...})`** — add `modules` and `methods` keys to the returned object: pass through the
  repo's entries (the generator side, `scripts/brain-library.mjs`, pins each file's SHA-256 + measured
  `tokenCost`, exactly as it already pins weights in `weights`).
- **`LIBRARY_JSON_SCHEMA`** — add `modules: MODULES_SECTION_SCHEMA` and `methods: METHODS_SECTION_SCHEMA`
  (both exported from `lib/module-reader.mjs`) to `properties`, so the published
  `schema/library.schema.json` admits the new sections. Until this lands, a `library.json` carrying
  them fails the library's own schema check — the reader validates both sections itself meanwhile
  (`validateModulesSection` / `validateMethodsSection`).

## 2. The pull: `scripts/brain-library.mjs` and `kingmaker models library`

- When the app pulls the library (today: fetch `library.json` from `LIBRARY_RAW`, download pinned
  weight files), also download each `modules[].path` and `methods[].path` file into a local **module
  root**, verifying SHA-256 on arrival (the reader re-verifies at load regardless — arrival
  verification is the cheap early refusal). Audience filtering belongs here too: an install that isn't
  the owner's should not even download `audience: "owner"` files; the reader's skip at load is the
  backstop, not the only gate. (Exposure control, per the corrected premise — not a paywall.)

## 3. The app: session start and the executor seam

- Wherever the app builds a session's context for a role model (the same place it would read
  `lib/brain-memory.mjs` state), call `assembleContext({...})` from `lib/module-reader.mjs` — or
  `buildPlan({...})` when an executor/clock will consume the result:

  ```js
  import { assembleContext, buildPlan, appendJournalSession } from './lib/module-reader.mjs';
  const { context, report, plan } = await buildPlan({
    library,                 // the pulled library.json object (carries .modules and .methods)
    moduleRoot,              // local dir the pull downloaded packs/methods into
    task: { text, tags, role },   // role = the profile role about to run
    classGb,                 // the device class from lib/mac-profiles.mjs classFor(ramGb)
    audience,                // 'owner' on the owner's installs, 'member' on other installs
    journalPath,             // device-local, e.g. <app support dir>/state-journal.json
  });
  ```

  Prepend `context` to the session's prompt assembly; hand `plan` to the executor (its `method.steps`
  are the action plan; its `sections` + `staging` + `totals.etaSeconds` drive staging and the clock);
  keep `report` in the session log as the receipt for what the model was briefed with.

- At session end, call `appendJournalSession(journalPath, { decisions, rejections, pending })`.
  Nothing else writes the journal; nothing sends it anywhere.

## 4. The Launcher: Data Sets → Kingmaker Brain Library

The Launcher's **Data Sets section already exists and is currently blank** for this content — do not
build a new section. The wiring:

- **Engine side (this repo):** `GET /admin/datasets` (`lib/datasets.mjs` `listDatasets`, routed in
  `lib/cli.mjs`) gains one entry: `brainLibraryDataset(library, { audience })` from
  `lib/brain-library-datasets.mjs`, where `library` is the installation's pulled `library.json`. The
  entry matches the endpoint's existing shape (`{ id, name, source, connector, items, documents,
  bytes, lastSync, syncStatus, error }`) with the item list attached as `catalog`. Item actions the UI
  offers come from `datasetsAction(item, 'download' | 'stream')` in the same module: download executes
  through the pinned-feed pull (§2) into the weights store / applications dir / module root; stream
  fetches on demand — modules/methods/knowledge **through Kingmaker** (this reader), models/apps
  through the library feed.
- **Launcher app side:** the split Launcher repo was not reachable as a clean checkout in this
  workspace (only engine build trees, e.g. `kingmaker-engine-build/launcher-src`, a Tauri app whose
  Data Sets view consumes `GET /admin/datasets`). The exact integration point there is that view: it
  renders the `brain-library` dataset's `catalog` grouped by kind, with per-item Download/Stream
  buttons bound to the endpoint actions above. No new section, no new route, and — per the corrected
  premise — **no pay gate**: the surface's only filter is the audience/exposure field.
- **Purpose, in the owner's words:** decentralize the weight/knowledge burden that hurts
  lower-quality machines — heavy knowledge does not have to live resident on weak hardware (stream),
  and what a user wants resident, they pin locally (download) — without a pay gate on top of it.

## 5. When the real modules and methods are pushed

The reader was built against fixture packs/methods (the actual training modules are still unpushed on
the owner's Mac). To adopt real ones: place each pack under the library repo's `modules/` and each
method under `methods/`, decompose packs into wings/rooms/drawers and methods into ordered steps with
`km` metadata (bench scores can start absent — unproven — and be filled by the bench pass), pin them in
`library.json` via the generator, and set `audience` deliberately per file (**owner** for proprietary
reasoning doctrine and procedures, per the exposure rule). Method files Kingmaker itself authors enter
the same way — the loop's step 7 — and are consumed by this same reader. No reader changes are needed.
