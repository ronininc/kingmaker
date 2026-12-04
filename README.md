# K Office — install / update shim

K Office is its own product — Kingmaker's paid command-center office, standalone the way
Scripture Armor is standalone. This shim is its install command: one copy-paste installs the
K Office program, and the same command keeps it current:

```
npx @ronininc/k-office@latest
```

or install the shim globally:

```
npm install -g @ronininc/k-office@latest
k-office-install
```

**Status: scaffold — not yet published.** Publishing the package and the releases it resolves
is the owner's act. The K Office repo's INSTALL.md is the full
install/entitlement/update contract; this page is the short version.

**The gates run first, before a single part is fetched:**

1. **Device (two-key).** The Launcher carries the device hash (its activation record); a
   release cut for one device carries the same hash in its manifest. Mismatch → the command
   dies here. A release with no binding is release-wide, and the shim says so out loud.
2. **Entitlement (Phase 4).** K Office is a paid surface. The install runs only when this
   installation holds an active entitlement for `addon.k-office`: ES256-signed against the
   pinned install-cert key, bound to this installation, unexpired, unrevoked (kill list /
   cert-status with the 3-day offline grace, fail-closed). Present it with
   `--entitlement <file>`; on later runs the office folder's stored record is re-verified.
   No active record → clean refusal (exit 4), nothing installed. The owner never uses this
   lane — his owner grant, minted on his own machine, is the owner path.

**How it works**

- **Always latest.** No version is baked in. Every run resolves K Office's current latest
  release and its `k-office.release/1` manifest first, then works from that manifest.
- **Fresh machine:** download the release unit in parts (each part's SHA-256 verified on
  arrival), reassemble it, verify the whole archive hash, extract, and verify **every file**
  against the manifest — then, and only then, run the unit's own installer over the verified
  tree. Any mismatch installs nothing.
- **Already installed:** diff the recorded file hashes against the latest manifest, fetch
  **only the parts containing changed files**, stage and hash-verify each changed file
  before applying it, and re-verify the end state on disk. No full re-pull; a mismatch
  leaves the running install untouched.
- The program lands in its own install root (`~/.local/share/k-office`; Windows:
  `%LOCALAPPDATA%\KOffice\program`). The office folder (seat tokens, ledger, entitlement,
  owner grant) is per-install state and is never written by an update.

Kingmaker is neither installed nor touched by this command — the products interoperate
over the CRM/dock, not by installing each other. By Ronin Inc. https://ronininc.org

## The sealed lane (Scripture Armor across the download path)

Mirrors the Kingmaker shim's sealed lane exactly: a release whose manifest
and parts travel as Scripture Armor packages resolves sealed — from a local
release dir carrying the sealed set (`k-office-manifest-pin.json` + sealed
manifest + key + sealed parts), or from a download-path base implementing
the route shape (`<base>/pin`, `/manifest`, `/manifest-key`,
`/assets/<name>`) when `K_OFFICE_DOWNLOAD_BASE` names one. The manifest
unseals in memory; parts unseal in memory behind both gates (device
binding, then the ES256 entitlement), which run exactly as before. One
difference, stated plainly: K Office has **no default download base** — no
route serves this repo's releases yet, so the remote sealed lane engages
only when the base is configured. Opening a sealed package requires
Node ≥ 24 (ML-KEM-768).

## The sealed command

The CRM serves each product's install command as a sealed envelope
(`ronin.install-command/1`), never as text. Hand this shim the envelope —
`RONIN_INSTALL_COMMAND_ENVELOPE=<base64url JSON>` or
`--command-envelope-file <path>` — and it unseals the command spec in
memory and executes its steps internally (the entitlement is still
presented separately, and both gates still run). The command string is
never displayed, logged, or written to disk.
