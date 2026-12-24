# Notes that go with the rebuilt pieces

## Film reference
A still project and a film project are separate scopes with separate approvals. A
finished file is measured from its own bytes: size, dimensions, frame count, digest.
Those numbers say the file is complete. They do not say it looks good; a person does.

## Phone compatibility and rollback
Before a phone-facing change goes out: record the running release, check that the
old release still answers its health check, cut over, check the new one the same way.
If the new one is not healthy, return to the recorded release. If the return also
fails, stay on hold and tell the owner. `service-transition.mjs` follows this order.

## Whole-release signing handoff
Three different keys: owner approval, app signing, release manifest. The preflight
sees public halves only. The person signing receives the exact tree digest and
compares it with the tree in front of them. The signed app is a new tree, so it is
measured again after signing. Nothing here calls a signing tool.
