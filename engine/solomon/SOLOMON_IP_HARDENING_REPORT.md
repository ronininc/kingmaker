# SOLOMON IP HARDENING REPORT

## 1. Executive summary

This pass added realistic friction against casual copying and unauthorized reuse.

It does **not** claim perfect protection.

It does:

- require a signed activation token for outside connector use
- require the same for high-risk mode
- bind activation to this install and this machine fingerprint
- keep packaged runtime code bundled and minified

## 2. What anti-theft / licensing protections were added

Added protections:

- local activation state stored on the device
- signed activation token verification with a built-in public key
- install-specific deployment id
- machine fingerprint matching
- clear activation status in the product
- clean reset tooling for controlled handoff

## 3. What is gated

These features are now gated behind a valid activation token:

- outside connector activation
- outside connector health testing
- high-risk mode enablement
- high-risk action approval and execution

## 4. What is still local-safe

These still work without activation:

- local-safe onboarding
- local governed evaluation
- replay
- audit chain
- outcome tracking
- manual draft setup
- safe local operator use

## 5. What code-hardening/obfuscation was applied

The packaged server runtime is now:

- bundled
- minified
- shipped inside the packaged desktop runtime

This reduces the easy copy-and-edit surface in the packaged handoff build.

## 6. What this protects against

This helps against:

- casual copying of the packaged app
- simple reuse on another machine without a matching token
- turning on outside connectors in an unactivated install
- turning on high-risk execution in an unactivated install

## 7. What it does NOT protect against

It does **not** protect against:

- a determined reverse engineer
- source-code theft from a full repo handoff
- cryptographic extraction by a skilled attacker
- unauthorized screenshots, recordings, or manual copying of outputs

This is commercial friction and operational control, not magic DRM.

## 8. Activation / license flow

The activation flow is:

1. Solomon creates a local deployment id
2. Solomon computes a machine fingerprint
3. Solomon shows a request code
4. Ronin issues a signed activation token for that install
5. The operator pastes the token into Solomon
6. Solomon verifies the signature and fingerprint match
7. Solomon unlocks only the licensed capabilities

## 9. Validation performed

Validated in this pass:

- unlicensed local-safe posture
- outside connector gate fails closed without activation
- high-risk gate fails closed without activation
- valid signed token activates the install
- mismatched token fails closed
- health and config surfaces show activation state
- packaged smoke validation still passes

## 10. Remaining limitations

- The current installer is unsigned.
- Activation is local-first and offline. There is no remote revocation service in this pass.
- A source-repo recipient still has more visibility than a packaged-app recipient.
