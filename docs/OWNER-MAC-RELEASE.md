# Releasing Kingmaker from the owner's Mac

One script does it: `scripts/mac-release.mjs`. It has to run on the owner's Mac, because only that Mac has the Apple certificate, the saved Apple login and the offline release key. Never put any of them in Git, GitHub Actions, a release, a log or a chat, and never replace them here.

Kingmaker stands alone, so a public release carries no Ronin Launcher.

**A release starts from the last published Kingmaker.** The script gets it, checks that Ronin signed it, and puts this version's code, menu bar app and icons on it. The engine, voice, browser and knowledge parts inside stay as published. That is why it needs no engine source.

It works on a copy of the Kingmaker in Applications if that is exactly the published one: Ronin's seal is whole, no file it names is missing (Apple's own check lets languages be missing), and the receipt its installer left fits the app and names the same signed release. In any other case it downloads the published one. It decides that by itself, and the Kingmaker in Applications is only read.

## Before the first run

- A clean copy of Kingmaker's `main`, with `package.json` at the version to release and `docs/releases/<version>-notes.md` written.
- About 12 GB free, or 16 on a Mac that has no Kingmaker in Applications. `check` works the number out from what is already there, and says so when there is too little. `node scripts/make-room.mjs` helps to make room.
- A good **Release rehearsal** (GitHub, Actions). It practises the whole build on one of GitHub's Macs, without any keys, so a mistake shows up there and not halfway through an evening.

Tell the script where the offline release key is:

```sh
export KINGMAKER_RELEASE_SIGNING_KEY="/path/to/offline-release-key.pem"
```

The saved Apple login is `ronin-notary` unless `KINGMAKER_NOTARY_PROFILE` names another.

## The five steps

```sh
node scripts/mac-release.mjs check
```

Looks at everything and lists what is missing, in one go. It changes nothing.

```sh
node scripts/mac-release.mjs build
```

Takes the published app (a download is about 3 GB), puts the new version together, signs every program in it with the Developer ID and Apple's timestamp, has Apple notarize it, packs and signs the release, builds the installer, and checks the finished files. Nothing is published. The files go to `dist/release/v<version>`.

If it stops, run `build` again. It carries on from the last thing it finished: the download, the signed app or the finished parts. It only does so with what was made from the same commit, and it checks it first. What an earlier try did not finish goes first, so that its room is free again. Finished parts are only thrown away when they are proven to be wrong, not when there was no room to check them. To start over, delete the `dist` folder.

```sh
node scripts/mac-release.mjs try
```

Opens the new installer, with the release read from this Mac. Install it, talk to it, pair a phone, quit it and open it again. A second Mac that never had Kingmaker is the better test.

```sh
node scripts/mac-release.mjs accept
```

First looks for itself: the Kingmaker in Applications must be exactly this build, and open. Then it asks whether each of those four things worked, in a window with buttons. One "No" stops it. Answer only for what you tried.

```sh
node scripts/mac-release.mjs publish
```

Checks the files again, asks once more with a button, tags the source commit, uploads a draft, compares every uploaded file with the local one, and only then makes it the latest release. A failed upload stays a draft. It never replaces a published release or goes back to an older version.

Then it sends the same files to the update server. **That is how installed copies get it**: each one looks there when it starts and when its Mac wakes, and updates itself. If this last part is cut off, run `node scripts/mac-release.mjs reach`: it asks that server first and carries on from there. It needs the Cloudflare sign-in on this Mac (`npx wrangler login --profile ronin-personal`), and `check` tests that. Once the update server has the release, the parts are removed from this Mac: 3 GB that are in both places by then.

## Where the room goes

No step holds more than one packed and one unpacked Kingmaker at a time. With the sizes of 4.6.3 (2.9 GB packed, 5.0 GB unpacked):

| Step | On the disk at its fullest |
|---|---|
| getting the published app | the download and the app that comes out of it: 7.9 GB |
| signing | the published app, and the programs that signing writes again: about 8.3 GB |
| Apple's check, packing | the signed app, and a zip of it or its parts: about 8.2 GB |
| the two checks of the parts, and `publish` | the parts and one unpacked copy: about 8.2 GB |
| `try` | the parts, the new app next to the installed one, and the 2 GB the installer keeps free: about 10.2 GB |

`check` asks for the last of these and 1 GB more, for what the Mac itself uses up in the meantime. What this release has in `dist` already is taken off, and a build that carries on from the signed app or the finished parts asks for that 1 GB no more. `build` and `publish` look again on the way, for what is still to come. On a Mac without Kingmaker the new one stays on top from `try` on, so there `publish` is the fullest: about 13.2 GB, and `check` asks for 16.

A copy of the Kingmaker in Applications takes no room of its own, so with that the first three rows are lower. The last one is not, so `check` asks for the same either way.

The two checks of the parts do not need the signed app beside the unpacked one: it is listed, file by file, before it is packed, and what comes out of the parts is held against that list.

## When there is not enough room

`check` says how much is free and how much a release needs. This makes the room, with one line and one window:

```sh
curl -fsSL https://raw.githubusercontent.com/ronininc/kingmaker/main/scripts/make-room.mjs -o ~/make-room.mjs && node ~/make-room.mjs
```

It looks first, which can take a few minutes. Then a window says what can go, in a few groups with sizes. **Make room** removes it, **Show the list** opens the list of exact folders first and asks again, **Stop** changes nothing. At the end it says how much is free by measuring, and gives the line that starts the build. If that is not enough, it says how much is missing and one thing to do next.

It takes only what a program made and can make or fetch again. The name of a folder is never enough: every file in it has to be called what that program calls its files, or carry its checksum or seal.

- Downloads that npm, Homebrew, Go, Cargo, pip and the Kingmaker installer keep. Go's modules have to fit Go's own checksums, and the installer's parts have to be on GitHub.
- Build leftovers of Rust, Go and Xcode. Finished programs stay.
- Spare copies of Kingmaker that are, to the byte, a published version, the app beside them, or a file on GitHub, as long as a whole Kingmaker of the same version or a later one is in Applications.

It leaves alone keys, models, app data, everything in Applications, everything a release has put together, anything that is partly only in iCloud, and anything in a project that is not under git or has work that is not saved or not pushed, in any of its folders. Anything something on the Mac starts from stays too, and so does a private build of Kingmaker, because it cannot be downloaded again. The packages of projects (`node_modules`) and uv's folder are only named, with their size: nothing on the disk shows for certain that nobody changed something in them or kept something there. What was left alone, and why, is in the same list (`~/make-room-list.txt`), also when nothing can go.

When it is cut off, the next run puts back what was only set aside, and offers to finish what was half gone.

`node scripts/make-room.mjs --look` prints the list and changes nothing. After a release, add the hash that `codesign -dv --verbose=4 /Applications/Kingmaker.app` shows as `CDHash` to `PUBLISHED` in the script, so that copies of that version are recognised. **Make room proof** (GitHub, Actions) runs it on one of GitHub's Macs, with real leftovers and things that must stay.

## When the engine itself has to change

Build the app with the engine's own packager (`npm run package:ghost` in the engine's source, with this checkout as `SOL_GHOST_SOURCE` and every runtime staged), carrying on the public keys of the published app (`Contents/Resources/kingmaker-runtime/authority-bootstrap.json`). Then: `node scripts/mac-release.mjs build --from-app <that Kingmaker.app>`.

## What it does not do

- It does not deploy the website. The site offers the new installer once its own check of the signed file list (`kingmaker-release-record.json`) passes.
- If Apple refuses the app, its reasons are in `xcrun notarytool log <submission id> --keychain-profile <name>`.

`scripts/owner-mac-release.mjs` is the last check and the upload behind `build` and `publish`. A release for a private repository can still carry a Launcher; run it by hand for that, with the Launcher app in place of `none`.
