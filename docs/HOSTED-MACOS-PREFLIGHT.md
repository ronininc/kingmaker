# Hosted macOS preflight

The `candidate/hosted-macos-preflight` branch combines the recovery source with the 8 GiB startup fix. It runs application and installer Swift type checks plus local fixture and startup tests on a hosted macOS runner. It does not launch Kingmaker, download a model, or use a production signing identity.

Linux check: `node --test test/startup-memory-budget.test.mjs test/job-inbox.test.mjs test/installer-look.test.mjs test/installer-signature.test.mjs test/standalone-installer.test.mjs`. The current recovery-based run passed 16 checks; the two macOS-only installer cases were skipped on Linux and are assigned to the hosted macOS run.

This check does not create or approve a distributable installer. Release still requires testing the exact signed native build, notarization, and a clean installation. Main, release tags, and the update feed are unchanged.
