# Gated studio tooling

Automation prepares a request and stops. A person signs one exact request. The
runner checks the signature, acts once, and writes a receipt.

These are rebuilds, written from descriptions of tooling whose original files are
not on GitHub. They are not the original files. `ledger.json` accounts for each of
the 49 source rows and says which are rebuilt, already on main, or kept elsewhere.

Nothing here is wired into the app. This folder is not part of the shipped payload.

    node --test test/studio-*.test.mjs
    node studio/gated/gate.mjs status <gate-folder>

## What the gate does and does not protect
- An approval covers one tenant, one action and one exact subject, for 15 minutes at most, once.
- Refused: no approval, forged, altered, expired, reused, or a subject changed after approval.
- An interrupted run waits for the owner. It is not retried.
- The gate trusts the public key it is started with. The owner must fix that key where automation cannot change it.
- A process running as the same user that can read the owner's private key can sign. Keep that key off the machine
  or behind a hardware prompt. File permissions alone do not separate a person from a program they run.

The host operations (services, Blender, signing, the CRM container) are passed in by the caller. The tests use stand-ins for them.
