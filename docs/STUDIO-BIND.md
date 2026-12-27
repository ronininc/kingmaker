# Studio bind: bind the Studio stack on the owner's Mac

Date: 2026-12-27. Code: `lib/studio-bind.mjs`, `catalog/studio-dependencies.json`, `test/studio-bind.test.mjs`.

## What changed and why

The Studio stack used to be gated at build time: a payload build with `--require-studio-stack` needed the Studio Mac's
owner key, installed Hermes Agent app, Kev runtime and a TSS artifact. The gate now checks owned code pins at build
and the machine bindings at run time on the Mac that runs Kingmaker.

- **Build gate** (`scripts/check-studio-dependencies.mjs`): `admitted` needs a `provenance` and every pinned file
  hash. `excluded` needs a `reason`; its pinned files are left out of the payload tar by `scripts/build-payload.mjs`.
- **Local bind**: `kingmaker studio bind` creates the owner key and role keys on this Mac, checks installed app
  pins and the optional Kev runtime, and writes a signed receipt. A missing app or runtime turns that one
  dependency `off`; it does not fail the install.
- **Run-time gate**: `requireStudioBinding(state, id)` refuses with `STUDIO_BINDING_REQUIRED:<id>` unless the receipt
  verifies and names that dependency `bound`. Wired into the website inbox, the website roles and local method
  iteration. A copied payload has no receipt on another Mac, so nothing Studio-bound runs there.

## Dependency states

| id | state | bind rule |
|---|---|---|
| `open-jev` | admitted | bound |
| `solomon-iteration` | admitted | bound (code pins verified) |
| `hermes` | admitted | bound when the capture helper exists and `/Applications/Hermes Agent.app` passes the pinned bundle id, team and CDHash check; otherwise off |
| `kev` | admitted | bound when hermes is bound and every local Kev runtime pin matches with facts; otherwise off |
| `openbot` | excluded | always off: no trusted native broker (`claimOnce`, `reviewOnScreen`) exists; the adapter is not in the payload |

## The launcher contract

After the launcher unpacks the payload into the app and the app starts, it calls one command:

```
kingmaker studio bind --json
```

Options: `--tenant ID` (default `local-owner`), `--instance ID`, `--kev-candidate FILE`, `--kev-facts TEXT`,
`--rebind`. Output is JSON: `{ ok, state, receipt }`, where `receipt` is:

```json
{
  "schema": "kingmaker.studio-bind/1",
  "version": "4.6.4",
  "boundAt": "ISO-8601",
  "catalogSha256": "…",
  "instanceId": "local-<16 hex>",
  "tenantId": "local-owner",
  "ownerKeySha256": "…",
  "authoritySha256": "… or null",
  "dependencies": { "<id>": { "state": "bound" } | { "state": "off", "reason": "CODE" } },
  "signature": "base64url"
}
```

Exit code 0 when the bind ran (even with some dependencies `off`). A second call returns the same receipt with
`alreadyBound: true`. Files: `<state>/studio-bind.json`, `<state>/studio-bind/{owner.key,owner.pub}`,
`<state>/studio-website/` (authority and role keys; only files 0600, directories 0700).

## What is proven where

Proven in this sandbox (Linux, no Mac): the gate is green, the full Studio payload builds and passes its own unpack
and start check with `openbot` left out, the bind command works from the unpacked payload, and the tests cover missing
app, changed app, missing runtime, good bind, tamper refusal, and the three run-time gates.

Not proven here: the real `codesign` check of a Mac's installed Hermes Agent app, a real Kev MLX run, and the capture
helper hash from a signed `--studio-release` app. Those are proven on the owner's Mac by one bind run and its receipt.
