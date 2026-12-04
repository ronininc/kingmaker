# Kingmaker — install / update shim

One command installs Kingmaker, and the same command keeps it current:

```
npx @ronininc/kingmaker@latest
```

or install the shim globally:

```
npm install -g @ronininc/kingmaker@latest
kingmaker
```

**How it works**

- **Always latest.** No version is baked into this package. Every run resolves
  Kingmaker's current latest release and its release manifest first, then
  works from that manifest. When the release travels sealed (see "The sealed
  lane" below), that manifest arrives inside a Scripture Armor package whose
  signatures the shim verifies before it trusts a single hash from it.
- **Fresh machine:** the shim downloads the release unit for your platform
  (Linux or Windows) in parts, verifies every part's SHA-256 against the
  manifest, reassembles the unit, verifies the whole archive hash, and only
  then runs the unit's own installer. A hash mismatch installs nothing.
- **Already installed:** the shim diffs your install's recorded file hashes
  against the latest manifest, downloads **only the parts containing changed
  files**, extracts and hash-verifies each changed file before applying it,
  and re-verifies the end state on disk. No full re-pull.
- **macOS:** there is no macOS unit in this release round (the frozen units are
  Linux and Windows; the Mac door is the separate app line). The shim says so
  plainly and installs nothing rather than pointing a Mac at the wrong archive.

Kingmaker is source-available (PolyForm Noncommercial 1.0.0) — free for
individuals. By Ronin Inc. https://ronininc.org/kingmaker

## The sealed lane (Scripture Armor across the download path)

A release cut with the bake's `--seal-manifest --seal-parts` travels as
Scripture Armor packages only. This shim prefers that set: it asks the CRM
download path (`KINGMAKER_DOWNLOAD_BASE`, default
`https://ronininc.org/download/kingmaker-release`) for the release pin,
unseals the manifest **in memory** (it is never written to disk), fetches
each part as its `<part>.scripture` asset, and unseals it in memory —
hash-checked against the pin before opening and against the manifest
after. Unsealed bytes land only in the shim's private work dir on their
way to becoming the installed files. A local release dir
(`KINGMAKER_RELEASE_DIR`) carrying the sealed set resolves the same way.
Older, unsealed releases keep using the plain GitHub lane. Opening a
sealed package requires Node ≥ 24 (ML-KEM-768); the opener refuses,
named, on anything older.

## The sealed command

The CRM serves each product's install command as a sealed envelope
(`ronin.install-command/1`), never as text. Hand this shim the envelope —
`RONIN_INSTALL_COMMAND_ENVELOPE=<base64url JSON>` or
`--command-envelope-file <path>` — and it unseals the command spec in
memory and executes its steps internally. The command string is never
displayed, logged, or written to disk.
