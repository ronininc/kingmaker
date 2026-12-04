# MAC FRESH INSTALL — Kingmaker 4.4.0, from a purge, by npm

Robbie's acceptance plan (2026-10-28 03:35 MST): purge what Kingmaker currently has on
this Mac, install the latest Kingmaker fresh with the npm commands, let it mint the
system fresh, leave the downloads running overnight, wake up to the light UI and a
fully functioning system.

## BEFORE ANY OF THIS RUNS — two publish steps that are not in this transfer

The npm commands below pull from the public doors. Tonight those doors do not yet
serve 4.4.0. Exactly what is missing, and whose act each is:

1. **The GitHub release.** The installer resolves
   `https://api.github.com/repos/ronininc/kingmaker/releases/latest` and downloads the
   asset `kingmaker-manifest.json` plus the parts it names. The 4.4.0 manifest + parts
   are built and hash-proven (this transfer's sibling folder `work/release-parts-4.4/`)
   but NOT published: this repo has no remotes and the VM's GitHub connector is dead,
   so the release is published from this Mac's signed-in `gh` (release `v4.4.0`,
   assets: `kingmaker-manifest.json`, `kingmaker-payload.tar.part-aa`,
   `SHA256SUMS-4.4.txt`, `PARTS-SHA256SUMS.txt`), then marked latest.
2. **The npm package + its darwin lane.** `@ronininc/kingmaker` is an unpublished
   scaffold (`~/workspace/npm-packages/kingmaker/`). Publishing is Robbie's act
   (npmjs.com scope settlement + `npm publish --access public`). And the scaffold's
   shim currently refuses macOS outright (exit 3, "no macOS unit in this release
   round") because round 1 had no Mac payload. The 4.4 parts ARE the Mac unit
   (manifest unit key `macos`, with the per-file index the shim diffs against) — the
   shim needs its darwin lane (platform `darwin` → unit `macos`, and the Mac install
   step in place of the Linux `install.sh` run) before the command below can succeed
   on this Mac. That lane is a small, defined change to `bin/install.mjs` in the
   scaffold; it has NOT been made yet.

Until both land, the purge below would leave this Mac with no way back to a working
Kingmaker except the hand-built app in the Trash and this transfer's payload. Do the
purge last, not first.

## 1. THE PURGE — Kingmaker only

Quit Kingmaker first (menu-bar crest → Quit, or `kingmaker stop` in Terminal). Then
ONE paste:

```
osascript -e 'tell application id "com.ronininc.solghost" to quit' 2>/dev/null; sleep 2; rm -rf "$HOME/Applications/Kingmaker.app" "/Applications/Kingmaker.app" "$HOME/Desktop/Kingmaker.app" "$HOME/Applications/Sol Ghost.app" "/Applications/Sol Ghost.app" "$HOME/Library/Application Support/sol-ghost" "$HOME/.kingmaker" "$HOME/.local/share/kingmaker-engine" && rm -f "$HOME/.local/bin/kingmaker" "$HOME/.local/bin/sol-ghost" && echo PURGED
```

What that removes, named: the app at all three locations (plus the old Sol Ghost
name); Kingmaker's whole data folder `~/Library/Application Support/sol-ghost`
(state, logs, metrics, light-runtime state, the bar-link key); the npm installer's
state `~/.kingmaker` and its install root; the CLI symlinks in `~/.local/bin`.

Then the keychain signer entries, by name — run these AFTER the paste above, and
read the warning first:

```
security delete-identity -c "Kingmaker Release" "$HOME/Library/Keychains/login.keychain-db"; security delete-generic-password -s "Kingmaker Release backup" "$HOME/Library/Keychains/login.keychain-db"; security delete-generic-password -s "Sol Ghost Owner Voice" -a "owner-print-key" "$HOME/Library/Keychains/login.keychain-db"; rm -rf "$HOME/.solomon-secure/kingmaker-release"
```

⚠️ **This part is irreversible, and it changes what "fresh" means.** Deleting the
`Kingmaker Release` identity + its backup (`~/.solomon-secure/kingmaker-release/
Kingmaker-Release.p12`) destroys the only copy of the installation's signer. A fresh
mint (`node scripts/kingmaker-release-identity.mjs create` from the Kingmaker source
checkout, on this Mac, by you) makes a NEW identity whose fingerprint will NOT match
the pin the 4.4 payload carries (`lib/release-identity.json`: sha256
`FE703A41F02C817ECDA367D38FD50A947E853F03FC84F3713317AE5AF3DA1BB1`). Consequences,
plainly: the re-mint + re-pin has to happen in the same sitting, before anything
verifies a signed manifest or the app is signed — that is the F-01/F-13 ceremony, and
a new build carrying the new pin is what ships after it. If you want the fresh system
WITHOUT re-minting the signer, skip this whole keychain block: the install then
re-mints its state, keys and enrollment fresh, and keeps the pinned signer it can
already verify.

### DO NOT TOUCH — the separate estate (not Kingmaker, survives the purge)

- `~/scripture-armor` and `~/.scripture-armor` — the Scripture Armor estate and its
  vault daemon's home. Different product, different custody.
- `~/.scripture-armor-tools` — the armor tools (sa-run) the Headscale agent wraps.
- The armor estate's agents: `org.ronininc.scripture-vaultd` (LaunchDaemon),
  `org.ronininc.headscale` (LaunchAgent). They are not Kingmaker's to purge.
- `~/.solomon` — the desktop app's data (Solomon's, a separate product).
- `~/Projects/` — your source checkouts, including the signer script's home.
- The hand-built 4.4.0 app currently in the Trash — leave it there until the fresh
  install is accepted; it is the rollback.

## 2. THE INSTALL — one paste, after the publish steps land

```
npm install -g @ronininc/kingmaker@latest && kingmaker install
```

What it does, in order: npm puts the `@ronininc/kingmaker` shim on this Mac; the shim
resolves the latest GitHub release, downloads `kingmaker-manifest.json`, pulls the
`macos` unit's parts, verifies every part's SHA-256, reassembles the archive and
verifies its whole-archive SHA-256 against the manifest (`2356f466…` for this build —
the full hash is in `work/release-parts-4.4/SHA256SUMS-4.4.txt`), extracts it, runs
the unit's installer, and records the install state at `~/.kingmaker/install-state.json`.
Any hash failure aborts before anything is applied.

(The one-shot form `npx @ronininc/kingmaker@latest` does the same without the global
install.)

## 3. FIRST START — the fresh mint

- Launch Kingmaker (or `kingmaker start` in Terminal). First start creates the data
  folder, the bar-link key, the daemon record and the light-runtime state fresh —
  nothing is inherited from the purged install.
- `kingmaker enroll` in Terminal (it refuses any non-terminal run, by design) walks
  the owner-voice enrollment with the bundled models.
- If you purged the signer (Section 1, keychain block): the re-mint + re-pin happens
  here, before updates can verify — `create` from
  `scripts/kingmaker-release-identity.mjs`, then the inside-out app signing (the
  F-01 paste), then the acceptance probe.

## 4. OVERNIGHT

Leave the Mac plugged in, lid open, Kingmaker running. What actually downloads
overnight is the model set for this Mac's profile (the 8 GB class set from the
catalog, ~10 GB across the router/writer/coder/vision picks) plus any first-run
runtime pieces. The payload itself is 26 MB — it lands in seconds; the models are
the night.

## 5. MORNING ACCEPTANCE — check these five

1. **Crest:** the Ronin crest is in the menu bar, state glow on — the app is running
   on its own signed runtime (not a borrowed one).
2. **Light UI:** `kingmaker light` in Terminal, then the window at
   `http://127.0.0.1:8931` — true-black window, status pill reading REFLEX ONLINE,
   this Mac's profile on the Router pane, real numbers (not UNMEASURED) on Overview
   once the meter has calls to count.
3. **Engine answers:** at the bar or in Terminal, ask something substantive and get
   a substantive answer on the local models — and ask one long, multi-part
   instruction: all parts answered, no deflection card.
4. **Fresh state:** `~/.kingmaker/install-state.json` names tag `v4.4.0`; the data
   folder's logs start from last night, not from the purged install.
5. **The other estate, untouched:** `launchctl print system/org.ronininc.scripture-vaultd`
   still shows the armor daemon running; `~/scripture-armor` is exactly as it was.
