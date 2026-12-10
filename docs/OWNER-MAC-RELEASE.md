# Owner Mac release workflow

The Mac signs with the existing Developer ID identity, notarizes via its existing Apple keychain profile, and signs the exact Kingmaker release manifest with the separate pinned Ronin release key. Never rotate either key here or put private material in Git, GitHub Actions, release archives, logs, or chat. Use an absolute, owner-readable-only file path outside the checkout for `KINGMAKER_RELEASE_SIGNING_KEY`. GitHub CLI uses the owner's existing authentication.

1. Build the exact app and Launcher from tracked source, sign their nested code and outer bundles, notarize and staple them. Create the app receipt with `node scripts/release-candidate-receipt.mjs describe <Kingmaker.app>`.
2. On the committed release tree, use the existing `release-parts.mjs` packager and pinned Launcher ZIP to stage the archive, parts and manifest; use the committed source and Launcher provenance. Keep assets private. No user data or locally enrolled keys belong in the app archive.
3. Run the local workflow to verify and sign with an owner-staging receipt. Validate a clean Launcher install of those exact signed artifacts in an isolated test channel, launch and restart Kingmaker, then verify distinct per-device identities and pairing. For the OroSolu Studio additionally test both apps concurrently with separate profiles/grants. A successful direct launch or Apple acceptance alone is not acceptance of Launcher install.
4. Only after acceptance, publish that accepted tag. The workflow uploads a draft, verifies the listed GitHub asset hashes, then marks the release latest. It checks the live tag and assets again. Production downloads on the website are separate; this workflow does not restore the website links and does not update the legacy R2 pointer. Launcher resolves the latest GitHub release itself.

Run from Kingmaker's repository with Node on the owner Mac:

```sh
# Set this to an existing owner-only local key file; never paste key contents.
export KINGMAKER_RELEASE_SIGNING_KEY="/path/to/offline-release-key.pem"
node scripts/owner-mac-release.mjs sign "<release-dir>" "<Kingmaker.app>" "<Ronin Launcher.app>" "<NOTES.txt>" "<staging.json>"
node scripts/owner-mac-release.mjs check "<release-dir>" "<Kingmaker.app>" "<Ronin Launcher.app>" "<NOTES.txt>" "<acceptance.json>"
KINGMAKER_CONFIRM_PUBLISH=vX.Y.Z node scripts/owner-mac-release.mjs publish "<release-dir>" "<Kingmaker.app>" "<Ronin Launcher.app>" "<NOTES.txt>" "<acceptance.json>"
```

The receipt has `schema` (`ronin.kingmaker.owner-staging/1` or `ronin.kingmaker.production-acceptance/1`), the exact `tag`, `candidate` from the app receipt command, and `launcherArchiveSha256` from the validated archive. A production acceptance receipt adds verified `launcherInstall`, `macAppLaunch`, `uniqueDevicePairing`, and `relaunch` booleans. Record only tests that actually ran. A failed upload stays a draft; review it before resuming. The workflow won’t overwrite an existing release or publish an equal or older version. The existing GitHub tag must already identify the exact, remotely reachable accepted source commit.
