# Studio bind: bind the Studio stack on the owner's Mac

Date: 2026-12-27. Code: `lib/studio-bind.mjs`, `catalog/studio-dependencies.json`,
`test/studio-bind.test.mjs`, `lib/keychain-seal.mjs` (`runSecurity`).

## What changed and why

The Studio stack used to be gated at build time: a payload build with `--require-studio-stack` needed the Studio Mac's
owner key, installed Hermes Agent app, Kev runtime and a TSS artifact. The gate now checks owned code pins at build
and the machine bindings at run time on the Mac that runs Kingmaker.

- **Build gate** (`scripts/check-studio-dependencies.mjs`): `admitted` needs a `provenance` and every pinned file
  hash. `excluded` needs a `reason`; its pinned files are left out of the payload tar by `scripts/build-payload.mjs`.
- **Local bind**: `kingmaker studio bind` takes the owner key from the owner-key anchor, creates the role keys on
  this Mac, checks installed app pins and the optional Kev runtime, and writes a signed receipt. A missing app or
  runtime turns that one dependency `off`; it does not fail the install.
- **Run-time gate**: `requireStudioBinding(state, id)` refuses with `STUDIO_BINDING_REQUIRED:<id>` unless the receipt
  verifies against the anchored owner key and names that dependency `bound`. Wired into the website inbox, the
  website roles and local method iteration. A copied payload has no receipt and no anchored key on another Mac, so
  nothing Studio-bound runs there.

## The owner-key anchor

The receipt is signed with an Ed25519 owner key. The public key used to verify it does not come from the state folder.
It comes from the **owner-key anchor**, which this code selects (never the receipt, never a file in state):

| Platform / setting | Anchor | Where the owner key lives |
|---|---|---|
| macOS (default) | login Keychain | generic-password item, service `Kingmaker Studio Owner`, account `owner-key`; value is the base64 PKCS#8 key, written through `security -i` (stdin, never argv), no `-U` (never overwritten) |
| not macOS (default) | private file | `~/.solomon-secure/studio-owner/owner.key` (file 0600, directory 0700) |
| `KINGMAKER_STUDIO_OWNER_ANCHOR=<absolute path>` | private file at that path | for headless runs and tests; set by the caller's environment, never by state |

Rules:

- The owner key is created once, on the first bind, and is never overwritten. `--rebind` reuses it. It is the Mac's
  Studio identity: `instanceId` is derived from its fingerprint unless `--instance` is given.
- A bind reads the key back from the anchor after writing it, so a key another process wrote first is the one used.
- The owner private key is never written into `<state>`, the receipt or the authority. Only its public key
  (`approvalPublicKey`) appears in `<state>/studio-website/authority.json`, and only its SHA-256 fingerprint
  (`ownerKeySha256`) appears in the receipt.
- Bind removes `<state>/studio-bind/` (the key folder that schema `/1` receipts kept in state) and any old receipt.
- Receipt schema is now `kingmaker.studio-bind/2`; a `/1` receipt has no anchored key to verify against and is
  refused (`STUDIO_BIND_RECEIPT_INVALID`).

Verification order in `readStudioBinding(state, { anchor })`: receipt shape → anchored owner key present
(`STUDIO_BIND_ANCHOR_MISSING`) → key fingerprint equals `receipt.ownerKeySha256` (`STUDIO_BIND_OWNER_KEY_MISMATCH`)
→ Ed25519 signature over the receipt payload (`STUDIO_BIND_SIGNATURE_INVALID`) → `authoritySha256` matches
`<state>/studio-website/authority.json` when not null (`STUDIO_BIND_AUTHORITY_CHANGED`).

## What the signature protects — and what it does not

The signature covers the JSON payload of `<state>/studio-bind.json` without the `signature` field:
`schema`, `version`, `boundAt`, `catalogSha256`, `instanceId`, `tenantId`, `ownerKeySha256`, `ownerKeyAnchor`,
`authoritySha256` and every dependency state and reason. It does not cover the raw key order or whitespace of the
file; a re-serialised receipt with the same JSON still verifies only if the bytes reserialise identically, so treat
the receipt as the signed object, not as a formatting definition.

**It protects against tampering with the Kingmaker state folder.** Editing any receipt field (for example changing
`hermes` or `kev` to `bound`), replacing or rewriting the authority file, dropping a different receipt, or planting
a different key (`owner.pub`, `owner.key`) in `<state>/studio-bind/` all fail. Swapping in another key pair with a
matching self-made receipt fails with `STUDIO_BIND_OWNER_KEY_MISMATCH`, because verification uses the key from the
anchor. A state folder copied to another Mac, or restored beside a different anchor, fails. A receipt from an older
schema fails. The signature also attests, at bind time, the pinned catalog hash, the named app and runtime pins
encoded in the dependency states, the tenant and instance, and the SHA-256 of the authority file (which carries the
public role keys and capture helper pin).

**It does not protect the code or a compromised owner account.**

- It does not cover Kingmaker's own code, the binder, the payload or the manifest. Do not read a valid receipt as
  proof that the running program is the published build; that is the payload manifest and the app code signature.
- Any program running as the owner can read the anchor: the Keychain item is readable by `security` for that user
  (the same reach the owner voice key has, see `lib/keychain-seal.mjs`), and the file anchor is any file owned by
  the user. A process with the owner's account can call `kingmaker studio bind --rebind` itself. The receipt stops
  a tampered or copied **state folder**; it does not stop code already running as the owner.
- It does not prove the outside facts again later (the app is still installed and matches its CDHash, the Kev
  runtime files still match): those are checked at bind. A bound dependency assumes the Mac was in that state at
  `boundAt`.
- On macOS, narrowing the Keychain item to Kingmaker's own code signature needs a Developer-ID-signed helper with a
  Keychain access group; today it is the login Keychain item read through `/usr/bin/security`.

## Dependency states

| id | state | bind rule |
|---|---|---|
| `open-jev` | admitted | bound |
| `solomon-iteration` | admitted | bound (code pins verified) |
| `hermes` | admitted | bound when the capture helper exists and `/Applications/Hermes Agent.app` passes the pinned bundle id, team and CDHash check; otherwise off |
| `kev` | admitted | bound when hermes is bound and every local Kev runtime pin matches with facts; otherwise off |
| `openbot` | excluded | always off: no trusted native broker (`claimOnce`, `reviewOnScreen`) exists; the adapter is not in the payload |

## The launcher contract

The Ronin Launcher runs this after placement, from its install and update flow: `kingmaker_install` in
`app/src-tauri/src/lib.rs` calls `install_identity::step`, and `step` in `app/src-tauri/src/install_identity.rs` runs
`studio_bind_report` on every Mac after the device-key step (also where that key step is left out). The hook is
docs/ronin-launcher-studio-bind.patch, applied to `ronininc/ronin-launcher` `main`. The command waits at most 30
seconds, and its lines go into the job popup. A bind failure or timeout only adds a warning line: it never undoes the
install. The launcher calls one command:

```
kingmaker studio bind --json
```

Options: `--tenant ID` (default `local-owner`), `--instance ID`, `--kev-candidate FILE`, `--kev-facts TEXT`,
`--rebind`. Output is JSON: `{ ok, state, receipt, alreadyBound? }`, where `receipt` is:

```json
{
  "schema": "kingmaker.studio-bind/2",
  "version": "4.6.4",
  "boundAt": "ISO-8601",
  "catalogSha256": "…",
  "instanceId": "local-<16 hex>",
  "tenantId": "local-owner",
  "ownerKeySha256": "…",
  "ownerKeyAnchor": "keychain | file",
  "authoritySha256": "… or null",
  "dependencies": { "<id>": { "state": "bound" } | { "state": "off", "reason": "CODE" } },
  "signature": "base64url"
}
```

Exit code 0 when the bind ran (even with some dependencies `off`). A second call returns the same receipt with
`alreadyBound: true`. Files in state: `<state>/studio-bind.json` and, when hermes is bound, `<state>/studio-website/`
(authority and role keys; only files 0600, directories 0700). No owner key file is in state.

## What is proven where

Proven in this sandbox (Linux, no Mac; `node --test test/studio-bind.test.mjs`, 13 tests pass): the gate is green;
the full Studio payload builds and passes its own unpack and start check with `openbot` left out; the bind command
works from the unpacked payload; and the tests cover missing app, changed app, missing runtime, changed Kev runtime
file, good bind, a forged receipt with planted state key files, owner-key reuse and refusal across anchors, anchor
removal, tampered receipt/authority, old schema refusal, the Keychain anchor's command shape with a fake `security`,
the default anchor choice, and the three run-time gates.

Not proven here: a real macOS Keychain round trip through `/usr/bin/security`, the real `codesign` check of a Mac's
installed Hermes Agent app, a real Kev MLX run, and the capture helper hash from a signed `--studio-release` app.
Those are proven on the owner's Mac by one bind run and its receipt.
