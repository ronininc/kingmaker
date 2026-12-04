# Library Feeder — DESIGN

The delivery architecture that feeds the private Kingmaker Brain Library
into the Discord Library. The library is proprietary but FREE (Robbie,
2026-11-05, fold-in items 11/14): no payment or entitlement mechanics
anywhere in the library or the reader. The Phase 4 entitlement issuer
built under Robbie's 2026-10-27 order ("Build the packager + entitlement
issuer now") is REMOVED by that later doctrine — see "Removed: the
entitlement issuer" below.

## The pipeline

```
private library (brains + skills, in the Kingmaker trees)
        │  bin/packager.mjs
        ▼
Discord-ready packages ──► posted to THE LIBRARY (Sanctum)
                              skills: the sealed file itself
                              brains: the sealed manifest (pull contract)
        │
        ▼
member's terminal command set opens / pulls the item directly — no
entitlement is issued, checked, or required at any step. Armor sealing
protects integrity and the intended recipient; it is not a pay gate.
```

## Robbie's delivery doctrine (2026-10-27 01:24 MST, verbatim)

> "github shouldnt be sending an installer remeber this is installed with
> temrinal commands now, the entire group, the launcher, the kingmaker, and
> the install all happen with their set of commands. we no longer need an
> installer. and this way one hash goes in the kingmaker vault minted at
> instillationand the other one goes in the lancher to match, this is what
> determines the specific set of hashes for that user, every user is
> randomized under the 256 bit archaic caharater format from those hashes.
> the hash in the kingmaker and in the launcher for eaxch install are the
> same and then they generate their the randomly in sync so they never
> mismatch unless outside influence happens, this also bypasses signing
> each time since the act of install trigfgers a signing deamon"

What that settles, in order:

- **No installer, no GitHub-as-installer.** The whole group — the Launcher,
  Kingmaker, and the install itself — happens through the member's terminal
  command set. Nothing in this repo builds, wraps, or ships an installer.
- **Install identity is minted at installation.** One hash is minted into
  the Kingmaker vault, the other into the Launcher to match. The pair
  determines that user's specific hash set, randomized under the 256-bit
  archaic-character (glyph) format. The pair generates the rest in sync,
  so the two sides never mismatch unless outside influence happens.
- **The act of install triggers a signing daemon** — per-release signing is
  bypassed; identity is established by the install itself.
- **Install identity is not an entitlement.** The install-minted hash pair
  above identifies an installation; nothing in this repo mints, checks, or
  requires an entitlement against it. (The pair's generation mechanics live
  in the install/Launcher side, not in this repo.)

## Free library — no pay gate (2026-11-05)

Robbie's doctrine, fold-in items 11 and 14: the Brain Library is
proprietary but FREE, and Data Sets exist to decentralize the distribution
burden — there is no pay gate. Concretely, in this repo:

- no entitlement issuer (removed — see below);
- no entitlement check in packaging, serving, or reading;
- no sku or entitlement field on any package manifest;
- no payment, invoice, or checkout flow of any kind.

## Removed: the entitlement issuer

c56ef5c shipped `bin/issuer.mjs` + `lib/issue.mjs`: an owner-run Phase 4
ES256 minter that issued entitlements (claims `{ sku, installId,
deviceSha256, expiresAt, order, issuedAt }`) after application approval +
invoice settlement, with an issuance ledger, plus a denylist-first refusal
in the minter. All of it is removed — files, ledger, test-key generation,
and the `library.*` / `addon.k-office` skus it minted. Nothing in the
packaging or reading path ever called the issuer, so packaging, armor
sealing, hashing, and unsealing are unchanged apart from dropping the
manifest sku field (see Packages).

K Office's own verifier (`~/workspace/k-office/lib/entitlement.mjs`) is a
different repo and is untouched; this feeder no longer mints for it.

## The denylist — disconnected, kept as a list

`lib/denylist.mjs` (the Sanctum denylist; list of record:
~/workspace/discord/DENYLIST.md) was consumed ONLY by the removed issuer,
as its pre-minting refusal. It never gated packaging, serving, or
unsealing — the packager and unsealer never imported it. With the issuer
gone, nothing in this repo imports it: it is kept as a standalone security
list so the owner's list and its matcher are not lost, and it gates
nothing in the library path.

## Packages

### Skill package (delivery: attachment)

The item (file or folder) is staged — copied into the output area first,
because the armor writes beside its input and a source library tree is
never written to — then sealed with the REAL Scripture Armor:

- file → `armor.mjs wrap` (one sealed package);
- folder → `armor.mjs wrap-repo` (per-file part packages under the armor's
  own sealed manifest, format scripture-armor-repo/2).

Sealing follows the Armor-Discord key-issuance rule (SPEC.md in
~/workspace/discord/armor): standing recipients are the owner and Solomon
Blake only; everyone else is sealed **per-drop, to that member's own armor
identity** — there is no shared member key. The packager seals to
`--to <label>` / `--to-self` and prints the recipient on every run. This
is recipient/integrity protection, not an entitlement or payment gate.

Beside the payload, a plain JSON manifest (schema `ronin.library-package/1`)
is the shelf index card: item id, title, kind, version, the sealed
payload's per-file sha256 + sizes, the content's sha256 (per-file
inventory for folders, plus an inventory digest), and the seal facts
the armor itself reports (recipient seal
fingerprint, canary, signature validity).

**Size discipline:** Discord's standard attachment limit is 25 MB
(26,214,400 bytes, `--max-attach-bytes`). A package whose largest single
attachable file exceeds the limit is refused and leaves nothing behind —
unless `--allow-oversize` is set, in which case it is packaged, flagged
`oversize: true`, and warned about on the manifest and stderr.

### Brain package (delivery: manifest-pull)

Models are GB-scale; they never ride Discord. What ships is a small
**sealed manifest** (schema `ronin.brain-manifest/1`), built from the
Kingmaker brain catalog (merged tree `lib/huggingbay-catalog.json`):

- the model's parts — every catalog entry sharing the model's repo name —
  each with file name, sha256, and sizeBytes; the total;
- model facts from the catalog (license, commercial use, abliterated flag,
  RAM class) and the model's size class (e.g. 27B);
- catalog provenance (file, source, builtAt, entry ids);
- the **pull contract**: the member's terminal command set fetches each
  part from the parts host, verifies every part's sha256 + size BEFORE the
  brain registers, refuses registration on any mismatch, and registers the
  brain only when every part verifies.

**The parts host is NOT built.** `pull.host` is `null` — a named,
to-be-filled pointer the owner fills before any brain drop ships. The
catalog's own downloadUrl values are recorded per part as provenance
only; they are not presented as the Library pull host. Nothing about the
host is invented in the manifest format.
