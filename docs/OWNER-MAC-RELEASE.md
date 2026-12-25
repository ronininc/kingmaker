# Releasing Kingmaker from the owner's Mac

One script does it: `scripts/mac-release.mjs`. It has to run on the owner's Mac, because only that Mac has the Apple certificate, the saved Apple login and the offline release key. Never put any of them in Git, GitHub Actions, a release, a log or a chat, and never replace them here.

Kingmaker stands alone, so a public release carries no Ronin Launcher.

**A release starts from the last published Kingmaker.** The script downloads it, checks that Ronin signed it, and puts this version's code, menu bar app and icons on it. The engine, voice, browser and knowledge parts inside stay as published. That is why it needs no engine source and no installed copy.

## Before the first run

- A clean copy of Kingmaker's `main`, with `package.json` at the version to release and `docs/releases/<version>-notes.md` written.
- About 20 GB free.
- A good **Release rehearsal** (GitHub, Actions). It practises the whole build on one of GitHub's Macs, without any keys, so a mistake shows up there and not halfway through an evening.

Tell the script where the offline release key is:

```sh
export KINGMAKER_RELEASE_SIGNING_KEY="/path/to/offline-release-key.pem"
```

The saved Apple login is `ronin-notary` unless `KINGMAKER_NOTARY_PROFILE` names another.

## The four steps

```sh
node scripts/mac-release.mjs check
```

Looks at everything and lists what is missing, in one go. It changes nothing.

```sh
node scripts/mac-release.mjs build
```

Downloads the published app (about 3 GB, once; a cut-off download carries on), puts the new version together, signs every program in it with the Developer ID and Apple's timestamp, has Apple notarize it, packs and signs the release, builds the installer, and checks the finished files. Nothing is published. The files go to `dist/release/v<version>`. If it stops after the app is put together, `build --from-app dist/app/Kingmaker.app` starts again at the signing step.

It ends by printing the line that opens the new installer against those local files. Install it, talk to it, pair a phone, quit it and open it again. A second Mac that never had Kingmaker is the better test.

```sh
node scripts/mac-release.mjs accept
```

First looks for itself: the Kingmaker in Applications must be exactly this build, and open. Then it asks whether each of those four things worked, in a window with buttons. One "No" stops it. Answer only for what you tried.

```sh
node scripts/mac-release.mjs publish
```

Checks the files again, asks once more with a button, tags the source commit, uploads a draft, compares every uploaded file with the local one, and only then makes it the latest release. A failed upload stays a draft. It never replaces a published release or goes back to an older version.

Then it sends the same files to the update server. **That is how installed copies get it**: each one looks there when it starts and when its Mac wakes, and updates itself. If this last part is cut off, run `node scripts/mac-release.mjs reach`. It needs the Cloudflare sign-in on this Mac (`npx wrangler login --profile ronin-personal`), and `check` tests that.

## When there is not enough room

`check` says how much is free and how much a release needs. This makes the room, with one line and one window:

```sh
curl -fsSL https://raw.githubusercontent.com/ronininc/kingmaker/main/scripts/make-room.mjs -o ~/make-room.mjs && node ~/make-room.mjs
```

It looks first. Then a window says what can go, in a few groups with sizes. **Make room** removes it, **Show the list** opens the exact folders first and asks again, **Stop** changes nothing. At the end it says how much is free by measuring, and gives the line that starts the build. If that is not enough, it says how much is missing and names the three biggest things it left alone.

It takes only what a program made and can make or fetch again, and only with proof on the disk, never because of a name:

- downloads that npm, Homebrew, Go, Cargo, pip, uv and the Kingmaker installer keep;
- build leftovers of Rust, Go and Xcode. Finished programs stay;
- spare copies of Kingmaker that are, to the byte, a published version, the app beside them, or a file on GitHub;
- npm packages of projects that nobody has used for three weeks, when `npm ci` brings back the same.

It leaves alone keys, models, app data, everything in Applications, and anything in a project with work that is not saved or not pushed. A private build of Kingmaker stays too, because it cannot be downloaded again; the list names it with its size. What it left alone, and why, is in the same list (`~/make-room-list.txt`).

`node scripts/make-room.mjs --look` prints the list and changes nothing. After a release, add the hash that `codesign -dv --verbose=4 /Applications/Kingmaker.app` shows as `CDHash` to `PUBLISHED` in the script, so that copies of that version are recognised.

## When the engine itself has to change

Build the app with the engine's own packager (`npm run package:ghost` in the engine's source, with this checkout as `SOL_GHOST_SOURCE` and every runtime staged), carrying on the public keys of the published app (`Contents/Resources/kingmaker-runtime/authority-bootstrap.json`). Then: `node scripts/mac-release.mjs build --from-app <that Kingmaker.app>`.

## What it does not do

- It does not deploy the website. The site offers the new installer once its own check of the signed file list (`kingmaker-release-record.json`) passes.
- If Apple refuses the app, its reasons are in `xcrun notarytool log <submission id> --keychain-profile <name>`.

`scripts/owner-mac-release.mjs` is the last check and the upload behind `build` and `publish`. A release for a private repository can still carry a Launcher; run it by hand for that, with the Launcher app in place of `none`.
