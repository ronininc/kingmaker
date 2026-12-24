# Which Kingmaker version is current

Read this before assuming a version. This is the one page that states them; other pages should link here.

| Where | Version | How it was checked (2026-12-24) |
|---|---|---|
| Published release | **4.6.3** | GitHub's latest release for `ronininc/kingmaker` is `v4.6.3`, published 2026-12-12 |
| This repository, `main` | **4.6.4, unreleased** | `package.json` on `main`; there is no `v4.6.4` release |
| The owner's installed app | not checked | last seen as 4.5.3 on 2026-12-02; read it on the Mac before relying on it |

What this means:

- A customer gets 4.6.3. Work on `main` has not been released.
- `package.json` is the source version. `app/Info.plist` and `installer/Info.plist` carry `@VERSION@`, filled in at build time.

Two copies of every build (owner's standing rule, 2026-11-11): this repository is where Kingmaker is tested and iterated; production is whatever the site is serving. When production is behind this copy, production is brought up to it.

Update this file whenever a release is published, `package.json` changes or the installed build changes. `test/current-version.test.mjs` fails when it and `package.json` disagree.
