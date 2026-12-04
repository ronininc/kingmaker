# MAC-SEAT COMPILE CHECKLIST — Kingmaker 4.5.2 items 3 + 4

Owner-run seat steps. Work in a FRESH clone of the public tree (a cut tree is never
reused), with the 4.5.1 app source (`app/Kingmaker.swift`, md5
`ebfcf2f393a0cb4db66f6379423bf395`). Every step stops at the first failure; the log
lines named are the receipts.

## 0. Stage the new files

```sh
cd ~/kingmaker-cut-452            # the fresh clone for this build
cp <app-work>/swift/WorkflowFeed.swift <app-work>/swift/WorkflowFeedView.swift <app-work>/swift/UIStoreMigration.swift app/
cp <app-work>/engine/lib/ui-store-migration.mjs lib/
patch -p1 --dry-run < <app-work>/patch/Kingmaker-452.patch   # must report clean, no fuzz
patch -p1 < <app-work>/patch/Kingmaker-452.patch
diff -q app/Kingmaker.swift <app-work>/patch/Kingmaker.swift  # no output = the patched file matches the reference copy
```

> The patch was verified fleet-side against a pristine 4.5.1 `app/Kingmaker.swift`:
> it applies with no fuzz and produces exactly `<app-work>/patch/Kingmaker.swift`.

Then, by hand (two one-line wirings, both in INTEGRATION.md):

1. `app/bundle.json` — `"swift"` becomes
   `["app/Kingmaker.swift", "app/WorkflowFeed.swift", "app/WorkflowFeedView.swift", "app/UIStoreMigration.swift"]`.
2. `scripts/build-app.sh` — the swiftc line gains the three new files after
   `"$here/app/Kingmaker.swift"`.
3. `lib/cli.mjs` — the `migrateUIStores` import + the `cmdStart` hook (INTEGRATION.md, Item 4).

## 1. Type-check the Swift (fast gate, no app build)

```sh
cd ~/kingmaker-cut-452
swiftc -typecheck app/Kingmaker.swift app/WorkflowFeed.swift app/WorkflowFeedView.swift app/UIStoreMigration.swift \
  -framework AppKit -framework ApplicationServices -framework QuartzCore -framework ServiceManagement
echo "typecheck exit: $?"
```

Expected: exit 0, no errors. (This is the repo's own pattern — `scripts/check-activity-card.mjs`
and `scripts/check-input-window.mjs` compile Swift with plain swiftc the same way.)
If swiftc names a line in the new files, that is a 4.5.2 defect: send the exact error
back; do not patch around it silently.

## 2. Build the thin app

```sh
scripts/build-app.sh            # → dist/Kingmaker.app (signs with the repo's own tooling)
scripts/build-app.sh --install  # optional: also installs to ~/Applications
```

Expected: `built …/dist/Kingmaker.app`. STOP if the signing step fails — that is the
known public-tree limit (signing tooling is not in the public repo); build the
standalone app through the normal engine-build sitting instead and note it.

## 3. Smoke — the workflow feed (item 3)

With the built app running and its engine up:

1. Right-click the menu-bar logo → **Workflow Feed** is in the menu and opens the panel.
2. `kingmaker job "write one sentence about a taco truck in Phoenix" --conversation soak-1 --json`
   → in the feed, a box appears: the asked text, **Working on it** with a ticking clock,
   then **Done** with the answer; expanding it shows the full answer lines.
3. Ask for an image at the bar ("make a poster for a taco night") → when the image
   lands in the bar, the job's box shows its thumbnail; click the box → larger preview
   + **Open the file** works.
4. Voice: wake Kingmaker and say **"open job one"** → the feed opens with the newest
   box expanded. Say **"yes"** afterwards in an unrelated moment → it is NOT consumed
   by the feed (it reaches the bar's normal gates).
5. Quit and relaunch the app → the feed still lists the earlier jobs (they come from
   `chats.json`, not from memory).

## 4. Smoke — the store migration (item 4), on a COPY of the real data

Never drill on the live folder. Use the engine's own sandbox shape:

```sh
SB="$(mktemp -d)/home"; mkdir -p "$SB/Library/Application Support/sol-ghost"
# A poisoned pre-upgrade store (the fixture from app-work/test/fixtures/legacy-poisoned):
cp <app-work>/test/fixtures/legacy-poisoned/chats.json "$SB/Library/Application Support/sol-ghost/chats.json"
SOL_GHOST_HOME="$SB/Library/Application Support/sol-ghost" node -e '
  import("./lib/ui-store-migration.mjs").then(({ migrateUIStores }) => {
    const r = migrateUIStores({ stateDir: process.env.SOL_GHOST_HOME });
    console.log(r.outcome, r.chats, r.backup);
  });'
ls "$SB/Library/Application Support/sol-ghost"
```

Expected: outcome `salvaged`, 2 chats, a `chats.json.pre-migration-*.bak` beside the
repaired `chats.json`, and `ui-store-migration.json` written. Then launch the built
app against a COPY of your real `sol-ghost` folder staged the same way and confirm
the sidebar shows every pre-upgrade chat and every project — including empty ones —
before the app is ever pointed at the live folder.

## 5. Regression gates (the tree's own)

```sh
node --test test/ 2>/dev/null || npm test   # the tree's suite, as in the 4.5.1 sitting
node <app-work>/test/ui-store-migration.test.mjs   # 23 checks, must print "23 pass, 0 fail"
```

The VM-side run of the second command already passed (output in the build report);
the seat run proves it against the seat's Node.
