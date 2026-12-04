# Kingmaker v4.4.1

A packaging fix for v4.4.0. No content changes — every file inside the payload is byte-identical to 4.4.0.

## The defect this fixes

In the v4.4.0 payload, 35 script files were baked **without their execute bit** (mode 0660 instead of executable). On a fresh manual install they could not be run at all — the installer answered "permission denied":

- `bin/kingmaker` — the Kingmaker CLI itself
- `bin/sol-ghost` — the surface entry point
- `vendor/kingmaker-cli-hub/kingmaker-cli-hub` — the CLI Hub script, executed directly by the connector code
- 32 further shebang entries (armor harness/test scripts and vendor scripts), all with the same defect

The 4.4.0 bake normalized the modes of only the two `bin/` entry points in its checklist and never checked the rest. That check is now part of the bake itself: the payload builder refuses to produce a tar if **any** file with a shebang lacks the owner-exec bit.

## What changed

- Payload archive re-issued with the 35 entries at mode 0770. Header modes only — the tar's internal `payload.json` index (377 files) hash-matches exactly as it did in 4.4.0, and still reads version 4.4.0 inside, because the content is the 4.4.0 content; 4.4.1 is the corrected packaging.
- **New payload SHA-256:** `c553e9a41e6940e18d6adf934b4745891b0f489b38a8f470a220818dccbe7e2a`
  (supersedes the 4.4.0 payload `2356f466b07f5d20f89d0acae54c700d42c3e3d41858000137495354af024af0`)
- If you installed 4.4.0 and hit "permission denied", either install this payload or apply the known one-line workaround to the 4.4.0 staging (see the v4.4.0 notes / #releases).

## Honest notes

- **The manifest in this release is UNSIGNED** — the same disclosed state as v4.4.0. The offline release-signing key ceremony is still pending. Verify by payload hash only.
- The Launcher assets on this release are carried over unchanged from v4.4.0 — Launcher **0.3.2**:
  - macOS: `Ronin-Launcher-0.3.2.dmg` — SHA-256 `7b1b24d18eb4f3c20d9af48a6ddb9df13aa6679a0f1453436755cfcba8e22f16`
  - Linux: `Ronin-Launcher-0.3.2_amd64.AppImage` — SHA-256 `cc8a17c6cd70d7343ffcb999d670a8d167bdc7330c11787643c501fbeb0ca9fa`
- Kingmaker is free. Source-available under PolyForm Noncommercial.
