# Solomon — Free, Self-Signed macOS Signing (Local Sovereignty)

**Scope:** The operator's OWN Mac. No Apple Developer account. No `$99/yr`. No cloud dependency.

This document describes the local-sovereignty signing path that lets the packaged
`Solomon.app` keep a **stable code signature** across rebuilds — which is exactly what
makes macOS **TCC** (the Transparency, Consent & Control permission store) *remember* the
microphone and camera grant instead of re-prompting (or silently dropping the grant) on
every new build.

## Why a stable signature matters for TCC

macOS keys a granted TCC permission (mic, camera, …) to an app's **designated
requirement (DR)**, which is derived from its code signature.

- An **ad-hoc** signature (`codesign --sign -`) has **no stable identity**. Every rebuild
  produces an effectively different requirement, so TCC treats each build as a *new,
  unknown app* and the mic/camera grant is forgotten. This is the "voice keeps asking
  for the microphone again" / "camera permission won't stick" symptom.
- A **self-signed certificate with a fixed name** (`Solomon Local`) gives the app a
  **constant DR** across rebuilds. TCC then recognizes each rebuild as the *same* app and
  **persists** the grant.

You do **not** need an Apple Developer account for this. A self-signed code-signing
certificate is free and created entirely on your machine.

## The flow

1. **Create the stable identity once (idempotent):**

   ```sh
   npm run solomon:mac-selfsigned-identity
   ```

   This ensures a persistent self-signed code-signing identity named **`Solomon Local`**
   in your login keychain. If it already exists it is **reused** — never regenerated
   (regenerating would mint a new key, change the DR, and make TCC forget again).

   Under the hood: `openssl` mints a private key + self-signed X.509 certificate with a
   `codeSigning` extended-key-usage, `security import` places it in the login keychain,
   and `security set-key-partition-list` authorizes `/usr/bin/codesign` to use it without
   an interactive prompt. (You can also create the same identity by hand in **Keychain
   Access → Certificate Assistant → Create a Certificate…**, type *Code Signing*, name it
   `Solomon Local`.)

2. **Package + sign the private build with that identity:**

   ```sh
   SOLOMON_SIGNING_IDENTITY="Solomon Local" npm run package:mac
   ```

   `desktop/run-electron-builder.mjs` detects the identity and signs the **whole app
   closure inside-out** via `scripts/solomon-mac-selfsigned-sign.mjs`: native `.node`
   addons and `.dylib`s first (deepest-first), then nested `.framework`s, then helper
   `.app`s, then the outer `Solomon.app` — every Mach-O sealed with the **same** stable
   identity, under **hardened runtime**, carrying the entitlements in
   `desktop/entitlements.mac.plist` (listed under [Entitlements](#entitlements)).

3. **Verify (static, any host):**

   ```sh
   npm run solomon:mac-selfsigned-tcc-proof
   ```

   Static checks run anywhere (entitlements declare mic + camera and keep the hardened-runtime
   compatibility keys, the identity name is
   fixed, the flow is idempotent, the signer signs inside-out and verifies, notarization
   is never claimed). The codesign/keychain/TCC steps run only on macOS and are reported
   **DEFERRED-TO-MAC** off macOS — never faked green.

## What self-signing CANNOT do (disclosed honestly)

Self-signing is **not** a substitute for Apple's paid distribution chain:

- **No notarization.** Notarization requires a paid Apple Developer ID; it is **not**
  performed and is **never claimed**.
- **Not Gatekeeper-clean for OTHER Macs.** A self-signed build is trusted for **local
  use on the machine that created (or explicitly trusts) the identity**. Distributing it
  to someone else's Mac would still hit Gatekeeper / notarization warnings.
- This is the **correct scope for a personal, single-owner program** — the owner running
  their own Solomon on their own hardware — not a limitation being hidden.

For public, multi-Mac distribution you would still configure a Developer ID certificate +
notarization (`SOLOMON_RELEASE_SIGNING=required` with `APPLE_ID` / `APPLE_TEAM_ID` /
`CSC_LINK` / `CSC_KEY_PASSWORD` / `APPLE_APP_SPECIFIC_PASSWORD`); that path is unchanged
and untouched by this local-sovereignty flow.

## Entitlements

`desktop/entitlements.mac.plist` grants six entitlements. It is **not** only mic + camera:

| Entitlement | Why |
| --- | --- |
| `com.apple.security.device.audio-input` | Microphone: wake word, voice commands, spoken turns. |
| `com.apple.security.device.camera` | Camera: governed vision capture. |
| `com.apple.security.automation.apple-events` | Governed Mac control through osascript / System Events. Under the hardened runtime, Apple Events to other apps are denied without it (paired with `NSAppleEventsUsageDescription`). |
| `com.apple.security.cs.disable-library-validation` | Hardened-runtime exception. The bundled PyInstaller/Python/Go sidecars (wake spotter, Kokoro TTS, speaker-id, guardrails, Goose, whisper-cli) must load libraries that are not signed by the app's identity. Without it a PyInstaller one-file binary cannot `dlopen` its extracted libpython and exits 255. |
| `com.apple.security.cs.allow-jit` | Hardened-runtime exception, applied together with the one above to the standalone sidecar executables. |
| `com.apple.security.cs.allow-unsigned-executable-memory` | Hardened-runtime exception, applied with the two above to the sidecar executables. |

The sidecars are spawned as their own processes and do not inherit the app's entitlements, so
`scripts/solomon-mac-selfsigned-sign.mjs` applies them to each standalone executable directly.
Accessibility, Full Disk Access and Screen Recording are TCC grants you give in System Settings, not
entitlements.

## Files

| File | Role |
| --- | --- |
| `scripts/solomon-mac-selfsigned-identity.mjs` | Idempotently create/reuse the fixed `Solomon Local` code-signing identity. |
| `scripts/solomon-mac-selfsigned-sign.mjs` | Sign the whole `Solomon.app` closure inside-out with that identity + entitlements. |
| `desktop/entitlements.mac.plist` | Declares the six entitlements above (mic, camera, Apple Events + three hardened-runtime exceptions). |
| `desktop/run-electron-builder.mjs` | Wires `SOLOMON_SIGNING_IDENTITY` → the inside-out signer for private builds. |
| `scripts/solomon-mac-selfsigned-tcc-proof.mjs` | Static (any host) + on-Mac (DEFERRED off macOS) proof of the whole path. |
