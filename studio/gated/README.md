# Gated studio tooling

Automation prepares a request and stops. The owner answers it by button or by voice. The
runner checks the signature, acts once, and writes a receipt.

These are rebuilds, written from descriptions of tooling whose original files are
not on GitHub. They are not the original files. `ledger.json` accounts for each of
the 49 source rows and says which are rebuilt, already on main, or kept elsewhere.

The gate and its questions ship inside Kingmaker (`lib/owner-gate.mjs`, `lib/gated-runner.mjs`, `lib/ask-gate.mjs`).
The tools in this folder are not part of the shipped app: you bind them to the runner yourself.

    node --test test/studio-*.test.mjs
    node studio/gated/gate.mjs status <gate-folder>

## What the gate does and does not protect
- In the Kingmaker app, each waiting request is said aloud and shown on a card with Yes and No. Requests go in `owner-gate` in Kingmaker's state folder. A spoken yes counts only when your voice is allowed to approve (`kingmaker voice`), and for two minutes; the buttons last until the request expires.
- Outside the app, `gate.mjs ask <gate-folder> <nonce>` opens a dialog with the same two buttons, or draws them in the terminal over SSH. Return means No. Nothing is typed.
- What was shown is exactly what gets signed. A request too long to read on one card is not asked.
- An approval covers one tenant, one action and one exact subject, for 15 minutes at most, once.
- Refused: no approval, forged, altered, expired, reused, or a subject changed after approval.
- An interrupted run waits for the owner. It is not retried.
- The gate trusts the public key it is started with. The owner must fix that key where automation cannot change it.
- A process running as the same user that can read the owner's private key can sign. The app makes that key for itself (`owner-gate-key`, readable by this account only), so the buttons
  stop automation that follows the rules, not hostile software already running as you.

The host operations (services, Blender, signing, the CRM container) are passed in by the caller. The tests use stand-ins for them.
