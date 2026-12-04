# Solomon install signing (private Mac build)

**What you need to do: nothing new.** The signing identity already exists:
`"Solomon Local"`, a self-signed code-signing certificate in your keychains. macOS
lists it as `CSSMERR_TP_NOT_TRUSTED`. That is expected, and `codesign` still uses it.

## Why it matters

macOS ties every permission you grant (Accessibility, Screen Recording, Microphone,
Camera) to the app's **designated requirement** (DR).

| Signature | DR | After a rebuild |
|---|---|---|
| ad-hoc (`--sign -`) | `cdhash H"…"`, which is new every build | every grant is silently lost |
| `Solomon Local` | `identifier "com.ronin.solomon" and certificate leaf = H"f7124c98…"` | grants persist |

Earlier private builds ran with `SOLOMON_RELEASE_SIGNING=local-unsigned` and no
`SOLOMON_SIGNING_IDENTITY`, so the self-signed signer never ran. Every rebuild got a
cdhash DR, and macOS forgot the grants each time.

## What changed

- `SOLOMON_SIGNING_IDENTITY` now defaults to **"Solomon Local"**
  (`scripts/solomon-mac-signing.mjs`).
- Two certificates carry that name: one in the login keychain (`3F7E2899…`) and one
  in `solomon-signing.keychain-db` (`F7124C98…`). The build **pins
  `F7124C98CC345C946A6ECBB07F2D3E356074DC14`**, so it signs with the same certificate
  every time. If you ever remove that certificate, the first match is used instead,
  and you'll re-grant once. Keep it. You can override the pin with
  `SOLOMON_SIGNING_IDENTITY_SHA1`.
- If the identity is missing, the build falls back to ad-hoc and prints a loud `!!`
  warning block.
- Hardened runtime and `desktop/entitlements.mac.plist` are unchanged. Signing is
  inside-out through the existing `scripts/solomon-mac-selfsigned-sign.mjs`.
- The **DMG is now built from the signed app**. Before, electron-builder made the DMG
  before the final signature, so the DMG held unsigned bytes. `hdiutil verify` checks
  the new DMG, and the build then mounts it read-only and re-verifies the app inside.

## Commands

```sh
npm run package:mac:signed        # package → sign ("Solomon Local") → verify DR → DMG from the signed app
SOLOMON_MAC_TARGET=dmg npm run package:mac   # same signing by default; app dir + DMG (ad-hoc fallback if identity missing)
npm run solomon:mac-verify-signing           # prove an existing build
node scripts/solomon-mac-signing.mjs --resolve   # which certificate the next build will use
```

The verify step runs `codesign --verify --deep --strict`, `codesign -dvvv` and
`codesign -d -r-`. It passes only when the signature is not ad-hoc, the hardened
runtime is on, both mic and camera entitlements are embedded, and the DR shows
`identifier "com.ronin.solomon"` plus a `certificate leaf`, not a cdhash.

Output: `desktop/dist/mac-arm64/Solomon.app` and `desktop/dist/Solomon-<version>-arm64.dmg`.

## Permissions (one time)

You have already run `tccutil reset` for Accessibility, ScreenCapture, Microphone and
Camera for `com.ronin.solomon`. The first launch of the signed install asks once, and
later rebuilds keep those grants. `npm run solomon:clean-boot -- --plan` prints those
commands again if you ever need them. It never runs them.

## Scope (honest)

Self-signed means local-owner scope only. The build is **not notarized** and is not
Gatekeeper-clean on other Macs; that needs a paid Developer ID. The build writes this
into `desktop/dist/MAC_BUILD_DISCLOSURE.txt`.
