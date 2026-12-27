# Studio bind: one seat key, receipts independent of any one node

Date: 2026-12-27. Code: `lib/studio-bind.mjs`, `catalog/studio-dependencies.json`,
`test/studio-bind.test.mjs`.

## What changed and why

The Studio stack used to be gated at build time on one Studio Mac. Now the launcher and the Studio integrations are
independent of the machine:

- **Build gate** (`scripts/check-studio-dependencies.mjs`): `admitted` needs a `provenance` and every pinned file
  hash. `excluded` needs a `reason`; its pinned files are left out of the payload tar by `scripts/build-payload.mjs`.
- **Seat bind**: `kingmaker studio bind` signs a local receipt with the owner's **seat key**. The seat key is one
  portable key file the owner holds and copies to each node:
  `~/.solomon-secure/studio-owner/owner.key` by default (file 0600, directory 0700), or
  `KINGMAKER_STUDIO_OWNER_ANCHOR=<absolute path>`. It is created once on the first bind and never overwritten. The
  private key is never written into `<state>`, the receipt or the authority. Only its public key
  (`approvalPublicKey`) appears in `<state>/studio-website/authority.json`; only its SHA-256 fingerprint
  (`ownerKeySha256`) appears in the receipt.
- **No machine pinning on dependencies**: every admitted dependency (`open-jev`, `kev`, `hermes`,
  `solomon-iteration`) is `bound` by the seat key, whatever this node has installed. `openbot` is excluded from the
  payload and always `off`. A missing or changed Hermes app, a missing capture helper or a missing or changed Kev
  runtime does not turn an integration off.
- **Run-time gate**: `requireStudioBinding(state, id)` refuses with `STUDIO_BINDING_REQUIRED:<id>` unless the seat
  receipt verifies and names that dependency `bound`. Wired into the website inbox, the website roles and local
  method iteration. The receipt is a seat licence: copying it (or the seat key) to another node still verifies there.

## Node facts are advisory

Bind records what this node has in `receipt.checks` (signed, informational):

| field | meaning |
|---|---|
| `captureHelperSha256` | hash of `KingmakerWebsiteCapture` next to the app, or `null` |
| `hermesApp` | `ok`, or the app check's short reason (`APP_NOT_INSTALLED`, `APP_PIN_MISMATCH`, `NOT_MACOS`, `CAPTURE_HELPER_MISSING`) |
| `kevRuntime` | `ok`, or the runtime check's short reason (`KEV_RUNTIME_NOT_STAGED`, `KEV_RUNTIME_PIN_MISMATCH`, `KEV_FACTS_REQUIRED`) |

The website authority is written whenever hermes is bound. The local Kev preview (`authority.kevPreview`) is added
only when this node's Kev runtime files match their pins, facts are given, and the capture helper exists; it carries
this node's runtime paths and facts. Without it, `kev` is still `bound` and site preview simply has no local runtime.

## Receipt

`readStudioBinding(state, { anchor })` checks: receipt shape → seat key present (`STUDIO_BIND_SEAT_KEY_MISSING`) →
key fingerprint equals `receipt.ownerKeySha256` (`STUDIO_BIND_SEAT_KEY_MISMATCH`) → Ed25519 signature over the receipt
payload (`STUDIO_BIND_SIGNATURE_INVALID`) → `authoritySha256` matches `<state>/studio-website/authority.json` when not
null (`STUDIO_BIND_AUTHORITY_CHANGED`).

Schema `kingmaker.studio-bind/3`. Receipt fields: `schema`, `version`, `boundAt`, `catalogSha256`, `instanceId`
(`seat-<16 hex>`, from the seat key, the same on every node of the seat), `tenantId`, `ownerKeySha256`,
`ownerKeyAnchor`, `authoritySha256`, `dependencies`, `checks`, `signature`. Bind removes `<state>/studio-bind/` (the
key folder older schemas kept in state) and any old receipt first. Older schemas are refused.

## What the signature protects — and what it does not

The signature covers the receipt payload without `signature`: the seat id, tenant, catalog hash, authority hash, every
dependency state and the node's `checks`. It protects against tampering with the Kingmaker state folder: editing a
dependency state, replacing the authority file, planting another key in `<state>/studio-bind/`, or forging a receipt
with a self-made key pair (fails with `STUDIO_BIND_SEAT_KEY_MISMATCH`) all fail. It does not cover Kingmaker's code,
the binder or the payload (that is the payload manifest and the app code signature). Any program running as the owner
can read the seat key file and call `kingmaker studio bind --rebind`. And the node facts are what bind saw at
`boundAt`; they are not re-checked by the gate. A receipt proves the seat bound the dependencies; it does not prove
that a particular Mac still has Hermes or Kev installed.

## Dependency states

| id | catalog state | receipt state |
|---|---|---|
| `open-jev` | admitted | bound |
| `solomon-iteration` | admitted | bound |
| `hermes` | admitted | bound (app check in `checks`) |
| `kev` | admitted | bound (runtime check in `checks`; local preview only with matching pins) |
| `openbot` | excluded | off (`OPENBOT_NATIVE_BROKER_MISSING`); adapter not in the payload |

## The launcher contract

`kingmaker studio bind --json` — options `--tenant ID` (default `local-owner`), `--instance ID`,
`--kev-candidate FILE`, `--kev-facts TEXT`, `--rebind`. Output: `{ ok, state, receipt, alreadyBound? }`. Exit 0 when the
bind ran; 1 when it threw (bad catalog, source mismatch, unusable seat key).

The Ronin Launcher runs this after placement, from its install and update flow: `kingmaker_install` in
`app/src-tauri/src/lib.rs` calls `install_identity::step`, and `step` in `app/src-tauri/src/install_identity.rs` runs
`studio_bind_report` on every Mac after the device-key step (also where that key step is left out). The hook is
docs/ronin-launcher-studio-bind.patch; PR ronininc/ronin-launcher#47 carries it. The command waits at most 30 seconds
and its lines go into the job popup. A bind failure or timeout only adds a warning line: it never undoes the install.

## What is proven where

Proven in this sandbox (Linux, no Mac; `node --test test/studio-bind.test.mjs`, 12 tests pass): a node with no Studio
app or runtime binds every admitted dependency with the facts recorded; changed or missing Hermes/Kev pins are
advisory and never off; matching pins give the local Kev preview; the seat key and receipt verify after copying to
another node while another key on that node or a missing key refuses; a swapped receipt or planted state key files do
not verify; the seat key is never overwritten and never in state; tampered receipt/authority and older schema are
refused; the three run-time gates open with a seat receipt even when the node lacks the app; the build gate is green
and the payload leaves openbot out.

Not proven here: a real `codesign` check of Hermes, a real Kev MLX run, and the capture helper hash from a signed
`--studio-release` app. Those are shown per node by its bind's `checks`.
