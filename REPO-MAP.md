# REPO-MAP — K Office's two repos

K Office ships as two repositories with two different jobs. Neither substitutes for the other.

## The product repo — `ronininc/k-office` (local tree: `~/workspace/k-office`)

The product itself: the standalone `k-office` program (`bin/k-office.mjs` — status, seats,
tokens, the `kingmaker_office` tool surface, the daemon runner), the office library (seats,
seat tokens, ledger, exchange, teller, market), the release builder
(`scripts/build-release.mjs`, which produces the `k-office.release/1` unit: tar + split parts
+ a manifest whose `files[]` carry every hash), and `INSTALL.md`.

**What the owner publishes from here:** the GitHub **releases** on `ronininc/k-office` — the
release assets the install shim resolves at run time (the latest `k-office.release/1`
manifest and its parts). A release can be cut device-bound (`--device-hash`), in which case
it installs only on the machine it was cut for.

## The install shim — `@ronininc/k-office` (this repo, `~/workspace/npm-packages/k-office`)

A thin npm package whose only job is the front door: `npx @ronininc/k-office@latest`
(bin `k-office-install`). It resolves the product repo's latest release manifest, then runs
the two gates before anything is fetched — the device gate (a device-cut release dies on
the wrong machine) and the Phase 4 entitlement gate (sku `addon.k-office`; no active
entitlement record, clean refusal, nothing installed) — then installs or diff-updates under
the verify-first doctrine: every part hashed on arrival, every changed file verified in
staging before any swap, a mismatch aborts with the running install untouched.

**What the owner publishes from here:** the npm package itself — `npm publish` of
`@ronininc/k-office`. Publishing is the owner's act, as is creating/pushing the GitHub repo
above; until both exist, the shim resolves nothing and fails honestly.

## The rule that keeps them separate

The shim contains no product code and the product contains no installer-of-itself beyond its
own unit install steps (`install.sh` / `install.ps1`, run by the shim after verification).
Update the product in the product repo and cut a release; update the door in this repo and
publish the package. K Office works with Kingmaker over the CRM and the dock — neither this
repo nor the product repo is part of Kingmaker, and installing K Office never installs
Kingmaker (or the reverse).
