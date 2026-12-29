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
- **No machine pinning on dependencies**: every admitted dependency (`open-jev`, `kev`, `hermes`, `openbot`,
  `solomon-iteration`) is `bound` by the seat key, whatever this node has installed. A missing or changed Hermes or
  OpenBot app, a missing capture helper or a missing or changed Kev runtime does not turn an integration off. No
  dependency is excluded from the payload any more.
- **Run-time gate**: `requireStudioBinding(state, id)` refuses with `STUDIO_BINDING_REQUIRED:<id>` unless the seat
  receipt verifies and names that dependency `bound`. Wired into the website inbox, the website roles and local
  method iteration. The receipt is a seat licence: copying it (or the seat key) to another node still verifies there.

## Node facts are advisory

Bind records what this node has in `receipt.checks` (signed, informational):

| field | meaning |
|---|---|
| `captureHelperSha256` | hash of `KingmakerWebsiteCapture` next to the app, or `null` |
| `hermesApp` | `ok`, or the app check's short reason (`APP_NOT_INSTALLED`, `APP_PIN_MISMATCH`, `NOT_MACOS`, `CAPTURE_HELPER_MISSING`) |
| `openbotApp` | `ok`, or the OpenBot app check's short reason (`APP_NOT_INSTALLED`, `APP_PIN_MISMATCH`, `NOT_MACOS`) |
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
| `openbot` | admitted | bound; broker and adapter in the payload (see below) |

## The launcher contract

`kingmaker studio bind --json` — options `--tenant ID` (default `local-owner`), `--instance ID`,
`--kev-candidate FILE`, `--kev-facts TEXT`, `--rebind`. Output: `{ ok, state, receipt, alreadyBound? }`. Exit 0 when the
bind ran; 1 when it threw (bad catalog, source mismatch, unusable seat key).

The Ronin Launcher runs this after placement, from its install and update flow: `kingmaker_install` in
`app/src-tauri/src/lib.rs` calls `install_identity::step`, and `step` in `app/src-tauri/src/install_identity.rs` runs
`studio_bind_report` on every Mac after the device-key step (also where that key step is left out). It binds the
exact bundle the placement callback handed over: the key step records that path in `pair_placed_app`; when the key
step is left out, it picks the candidate that reads as the version just placed (installer destination rule on a
tie), never just the first candidate. Both child pipes are drained while it waits, so enough output cannot block
the child. The hook is docs/ronin-launcher-studio-bind.patch; PR ronininc/ronin-launcher#47 carries it. The command
waits at most 30 seconds and its lines go into the job popup. A bind failure or timeout only adds a warning line:
it never undoes the install.

## The OpenBot broker

`lib/studio-openbot-broker.mjs` is the trusted native Hands of Horus broker the OpenBot adapter
(`lib/studio-openbot-website-review.mjs`) asks for. `createStudioOpenBotBroker({ state })` gives `claimOnce`,
`reviewOnScreen`, `approveOpenBot`, `expected` and `review`. OpenBot is admitted in the catalog; the broker, the
adapter and `lib/twin-routing.mjs` ship in the payload.

- **Role keys**: four Ed25519 keys in `<state>/studio-openbot/keys/` (0700 dir, 0600 files): `kingmaker`,
  `hermes` (outcome recorder), `hands-of-horus` (on-screen relay), `openbot`. All four differ. The openbot role's
  runtimeSha is the pinned OpenBot CDHash, so the trace is tied to the pinned OpenBot build.
- **claimOnce**: one file per lease in `<state>/studio-openbot/leases/` (create-if-absent, 0600). A lease can be
  claimed once; a restart does not release it.
- **reviewOnScreen**: accepts only `typeOnly: true, tools: false` and the exact pinned app identity. It runs the
  codesign check again, then over Peekaboo's scan-only Hands of Horus pipe: `see` OpenBot, `type` the request
  (clear), `see`, `press` Return, poll `see` until new text shows. It returns the two signed trace events
  (hands-of-horus typed, openbot returned) and the feedback text: the snapshot text after the typed request.
  Only `see`, `type` and `press` are ever called.
- **approveOpenBot**: accepts only the fallback licence derived from tenant, order and request hash.
- **review()**: builds the three leading trace events (Kingmaker issues to Hermes; Hermes returns incomplete;
  Kingmaker authorizes the OpenBot fallback), then runs the adapter, which checks the whole chain and returns
  `{ feedback, audit, productionWrite: false }`.
- **Website flow wiring**: `createStudioWebsiteInbox(state, { broker, runNative, serial })` calls `review()` only when the
  Hermes website draft job ends `failed` with a real Hermes draft failure (`HERMES_DRAFT_FAILED`,
  `INVALID_HERMES_DRAFT`, `UNVERIFIED_HERMES_DRAFT`; the run-native error is wrapped with `HERMES_DRAFT_FAILED`),
  the failed job id is the one the approval owns, the caller passes an `openBotUiSession` (8–96 chars) and the owner
  approval is still valid. Issuer throws (busy, expired or invalid approval, lease held, serial check) and other
  errors never fall back. It checks `openbot` is bound, reviews the owner-approved text on screen, and returns
  `{ state: 'done', fallback: 'openbot', evidence: { kind: 'openbot-onscreen-review', reviewRequired: true,
  instanceId, tenantId, orderId, jobId, hermesError, outputSha256, audit, productionWrite: false }, feedback, audit,
  productionWrite }`, where `jobId` is the failed Hermes job. One durable claim file per approval order in
  `<state>/studio-website/openbot-fallbacks/` (0600) is written before the review: a replay with the same approval
  returns the stored result and does not type into OpenBot again; a failed review keeps the claim and a replay is
  refused with `OPENBOT_FALLBACK_ALREADY_USED`. One on-screen review runs at a time per inbox; a second order
  during a review is refused with `OPENBOT_REVIEW_BUSY`. Without `openBotUiSession` the failed Hermes result is
  returned unchanged. `/jobs/website-draft` passes an optional `openBotUiSession` through; clients pass it
  through `submitApprovedWebsiteJob`, `kingmaker job website-draft --stdin [--openbot-ui-session <id>]`, or the
  `{ openBotUiSession }` option of `dispatchPrivateWebsite` (the native private website dispatch path).

## What is proven where

Proven in this sandbox (Linux, no Mac; `node --test test/studio-openbot-broker.test.mjs test/studio-bind.test.mjs`,
21 tests pass): a node with no Studio app or runtime binds every admitted dependency (OpenBot included) with the
facts recorded; changed or missing Hermes/OpenBot/Kev pins are advisory and never off; matching pins give the local
Kev preview; the seat key and receipt verify after copying to another node while another key on that node or a
missing key refuses; a swapped receipt or planted state key files do not verify; the seat key is never overwritten
and never in state; tampered receipt/authority and older schema are refused; the three run-time gates open with a
seat receipt even when the node lacks the app; the build gate is green and nothing is excluded from the payload.
For the broker (fake Peekaboo pipe and fake app check): a full fallback review types the request once, calls only
`see`/`type`/`press`, returns verified feedback and a 5-step audit; a changed app stops it before typing;
`claimOnce` is single-use and survives a restart; a non-type-only scope, a wrong pin and an aborted signal are
refused; wrong licences are refused.

For the website flow wiring (`test/studio-openbot-fallback.test.mjs`, real seat bind and local sockets, stub
Hermes run, fake pipe): a failed Hermes draft job falls back to the broker review and returns verified OpenBot
feedback with a 5-step audit, one lease, one durable claim, only `see`/`type`/`press`, and evidence tied to the
failed Hermes `jobId`; a replay returns the stored result without a second lease or typing; two orders cannot
overlap (the second is refused with `OPENBOT_REVIEW_BUSY`); a failed on-screen review keeps the claim and its
replay is refused with `OPENBOT_FALLBACK_ALREADY_USED`; a non-Hermes failure (issuer busy) and an invalid approval
never fall back; without an on-screen session the failed job returns unchanged and no broker state is made.

Not proven here: a real `codesign` check of Hermes or OpenBot, a real Kev MLX run, a real Peekaboo run against a
real OpenBot window (so the feedback extraction from the real accessibility tree is untested), and the capture
helper hash from a signed `--studio-release` app. Those are shown per node by its bind's `checks` and by a real run.
