# Which Kingmaker version is current

Read this before assuming a version. Do not assume the copies below agree — they rarely do.

| Where | Version | How it was checked (2026-12-02) |
|---|---|---|
| Published release (what the site hands out) | **4.5.3** | README's current-release line links the `v4.5.3` release; that is the published build |
| This repository, `main` (the testing copy) | **4.6.0 work, unreleased** | the next release is in development on this line and has not been published |
| The owner's installed app | **4.5.3** | `/Applications/Kingmaker.app`, verified 2026-12-02 |
| Public repository `ronininc/kingmaker` | `package.json` says 4.5.1; `README.md` says 4.5.3 | read from its `main` |

What this means:

- **Production is 4.5.3.** That is the only version a customer can download.
- **The testing copy is ahead of production.** Work on `main` here (4.6.0) has not been released.
- The version is not stored in this tree. `app/Info.plist` and `installer/Info.plist` carry `@VERSION@`, filled in at build time, and `package.json` (currently 4.5.1) is not the product version.

Two copies of every build (owner's standing rule, 2026-11-11): this repository is where Kingmaker is tested and iterated; production is whatever the site is serving. When production is behind this copy, production is brought up to it.

Update this file whenever a release is published or the installed build changes.
