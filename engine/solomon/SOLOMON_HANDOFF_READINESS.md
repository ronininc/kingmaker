# Solomon Handoff Readiness

## What State The System Is In

Solomon is ready for controlled outside review.

A clean handoff now starts in:

- `SAFE_MODE`
- `standard` execution mode
- local-only warning posture if `OPERATOR_API_KEY` is missing
- unlicensed local-safe posture until a valid activation token is added

## What This Means

This means:

- evaluations work
- governance works
- replay works
- first-run onboarding works
- local-safe use works
- outside connectors stay locked until activation
- high-risk mode stays locked until activation

## What Must Be Set Before Production-Like Use

Before production-like or partner connector validation, set:

- `OPERATOR_API_KEY`
- a valid device activation token
- real connector credentials for the outside system being tested

Do not treat Solomon as fully ready for outside connectors until all three are in place.

## How To Check The Runtime Quickly

1. Start Solomon from a fresh build.
2. Open `/api/health`.
3. Confirm:
   - `systemMode` is present
   - `operatorAuth.status` is present
   - `licenseActivation.activationState` is present
   - `LOCAL_WARNING` shows if no operator key is set

## How To Connect A Real Outside Provider

1. Open the connector settings page.
2. Check the device activation box and add the activation token if needed.
3. Use recognition or manual setup.
4. Fill in the missing fields.
5. Run the connector test.
6. Turn the connector on only after the test passes.

Solomon does not turn on a connector just because it was recognized.

## What Still Needs Outside Setup

- a real `OPERATOR_API_KEY`
- a real activation token for this install
- at least one real outside connector
- live partner-run health testing against that real connector

## What This Proves

This proves the product can be handed to a partner in a safe starting state.

It does not pretend that outside providers are proven without real keys, real activation, and a live partner-run check.
