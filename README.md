# library-feeder

The machinery that feeds the private Kingmaker Brain Library — brains +
skills — into the Discord Library. The library is **proprietary but FREE**
(Robbie, 2026-11-05, fold-in items 11/14): **no payment or entitlement
mechanics anywhere in the library or the reader** — no entitlement issuer,
no entitlement check, no pay gate, no sku on any package. Armor sealing is
integrity and recipient protection, not a pay gate: a packaged item opens
for the armor identity it was sealed to, and nothing in the packaging,
serving, or reading path asks for payment or an entitlement.

Design and doctrine: [docs/DESIGN.md](docs/DESIGN.md). Robbie's delivery
doctrine (2026-10-27) in short: **no installer, no GitHub-as-installer** —
the Launcher, Kingmaker, and the install all happen through the member's
terminal command set. Install identity is minted at installation: one hash
into the Kingmaker vault, the matching one into the Launcher, the pair
generating that user's hash set under the 256-bit glyph format, in sync,
with the act of install triggering a signing daemon.

## Tools

```sh
# Package a skill (file or folder) — real Scripture Armor seal + manifest
node bin/packager.mjs skill <file|folder> --id <item-id> [--title <t>]
     [--to <label> | --to-self] [--armor-home <dir>] [--expires <ISO>]
     [--out <dir>] [--max-attach-bytes <n>] [--allow-oversize] [--force]

# Package a brain — sealed manifest from the Kingmaker brain catalog
node bin/packager.mjs brain --entry <catalog-id> | --name <repo-name> [--catalog <path>]
     [same seal/size options]

# Open a package (member side / proof)
node bin/unseal.mjs <pkg.sealed> [--out <file>] [--armor-home <dir>]
node bin/unseal.mjs <pkg.sealed/> [--into <dir>] [--armor-home <dir>]
```

Armor tree resolution: `$SCRIPTURE_ARMOR_HOME` → `~/scripture-armor` →
`~/workspace/scripture-armor-v2` (dev fallback, reported on every run).
Armor identity home: `--armor-home`, else `$LIBRARY_FEEDER_ARMOR_HOME`,
else `./armor-home/` (git-ignored — keys live there and never leave it).

## Removed: the entitlement issuer (2026-11-05)

c56ef5c shipped a "Phase 4 entitlement issuer" (`bin/issuer.mjs`,
`lib/issue.mjs`) that minted paid entitlements for library skus (and for
`addon.k-office`). That mechanism is **removed**: the Brain Library carries
no entitlement issuance, no entitlement check, and no pay gate, and the
package manifests no longer carry an entitlement sku. K Office's own
verifier in `~/workspace/k-office` is untouched — this repo simply no
longer mints entitlements for anything.

`lib/denylist.mjs` is **kept but disconnected**: its only consumer was the
issuer, it never gated packaging/serving/unsealing, and nothing imports it
now. It remains as the standalone Sanctum denylist record (source of
truth: `~/workspace/discord/DENYLIST.md`); it gates nothing in this repo.

## Proof

`npm test` — 6 tests, all against the real things: the real armor tree, a
real skill from the Discord library staging tree (`aaa-modeling`), and
the real brain catalog's Qwen3.8-27B flagship entry.

- skill file: package → manifest hashes match source + payload → unseal
  roundtrip **byte-identical**
- skill folder: package → offline restore reproduces the tree byte-for-byte
- size gate: over-limit refused (nothing left behind); `--allow-oversize`
  packages and flags it
- brain: sealed manifest's parts/total/license verify against the catalog;
  sidecar content hash = unsealed manifest hash; `pull.host` is null
- no entitlement mechanics: no issuer files, no sku/entitlement field on
  skill or brain manifests, no entitlement or denylist reference in the
  packaging/serving/reading path
- denylist: matcher still works standalone; nothing in the repo imports it

## Wired / not wired

**Wired and proven**

- Packager (skills: file + folder; brains: catalog → sealed manifest) over
  the real Scripture Armor seal (`armor.mjs wrap` / `wrap-repo` at
  `~/workspace/scripture-armor-v2` on this VM — the seal entry points the
  Armor-Discord v1 proof used; nothing about the crypto is re-implemented).
- Unseal (single packages via the armor's `open-standalone.mjs`; folder
  restores offline against the armor's sealed manifest).

**Not wired / not built (named, not faked)**

- **The parts host for brains.** `pull.host` is null by design; the pull
  contract (fetch → verify every hash → register) is specified in the
  manifest format, the host itself is not built, and no host is invented.
- **The Discord bot / posting.** Nothing here posts to Discord, reads the
  server, or watches applications — packages are prepared here and posted
  by hand, exactly like Armor-Discord v1.
- **Per-member sealing.** The packager seals to any trusted label in the
  armor home; the member armor-identity exchange (public block in, label
  trusted, per-drop seal) is an owner-run act, not an automated flow in
  this repo. Sealing is recipient/integrity protection — it is not an
  entitlement or payment gate, and no check of that kind exists here.

## Layout

```
bin/    packager.mjs · unseal.mjs   (the CLIs)
lib/    armor.mjs (armor driver) · pack.mjs (packager core)
        denylist.mjs (standalone Sanctum denylist — disconnected, gates nothing)
        hashes.mjs
test/   proof.test.mjs (the battery above)
docs/   DESIGN.md (architecture + Robbie's doctrine, verbatim)
armor-home/ out/   — git-ignored; keys and packages never commit
```
