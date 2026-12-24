# Releasing Kingmaker from the owner's Mac

One script does it: `scripts/mac-release.mjs`. It has to run on the owner's Mac, because only that Mac has the Apple certificate, the saved Apple login and the offline release key. Never put any of them in Git, GitHub Actions, a release, a log or a chat, and never replace them here.

Kingmaker stands alone, so a public release carries no Ronin Launcher.

## Before the first run

- A clean copy of Kingmaker's `main`, with `package.json` at the version to release and `docs/releases/<version>-notes.md` written.
- The engine's source folder, on its latest `main`. Use the copy that already has the voice, guardrails, agent and knowledge parts downloaded; a fresh copy does not.
- The current Kingmaker installed. The build takes its public trust keys from there, so installed copies keep trusting the new one.
- About 30 GB free.

Tell the script where three things are:

```sh
export KINGMAKER_ENGINE_SRC="/path/to/the/engine"
export KINGMAKER_NOTARY_PROFILE="name-of-the-saved-apple-login"
export KINGMAKER_RELEASE_SIGNING_KEY="/path/to/offline-release-key.pem"
```

## The four steps

```sh
node scripts/mac-release.mjs check
```

Looks at everything and lists what is missing, in one go. It changes nothing.

```sh
node scripts/mac-release.mjs build
```

Builds the engine and the app, signs every program in it with the Developer ID and Apple's timestamp, has Apple notarize it, packs and signs the release, builds the installer, and checks the finished files. Nothing is published. The files go to `dist/release/v<version>`. If it stops after the app is built, `build --from-app <Kingmaker.app>` starts again at the signing step.

It ends by printing the line that opens the new installer against those local files. Install it, talk to it, pair a phone, quit it and open it again. A second Mac that never had Kingmaker is the better test.

```sh
node scripts/mac-release.mjs accept
```

Asks whether each of those four things worked, in a window with buttons. One "No" stops it. Answer only for what you tried.

```sh
node scripts/mac-release.mjs publish
```

Checks the files again, asks once more with a button, tags the source commit, uploads a draft, compares every uploaded file with the local one, and only then makes it the latest release. A failed upload stays a draft. It never replaces a published release or goes back to an older version.

Then it sends the same files to the update server. **That is how installed copies get it**: each one looks there when it starts and when its Mac wakes, and updates itself. If this last part is cut off, run `node scripts/mac-release.mjs reach`. It needs the Cloudflare sign-in on this Mac (`npx wrangler login --profile ronin-personal`), and `check` tests that.

## What it does not do

- It does not deploy the website. The site offers the new installer once its own check of the signed file list (`kingmaker-release-record.json`) passes.
- If Apple refuses the app, its reasons are in `xcrun notarytool log <submission id> --keychain-profile <name>`.

`scripts/owner-mac-release.mjs` is the last check and the upload behind `build` and `publish`. A release for a private repository can still carry a Launcher; run it by hand for that, with the Launcher app in place of `none`.
