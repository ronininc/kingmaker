# Release Gates

Release readiness is decided by evidence, never UI copy.

## Source-tree gate

- strict app build
- server build
- desktop asset build
- August 2 required aggregate
- exhaustive declared proof matrix
- zero failed declared proofs
- dependency-prune validation
- clean-clone install/build

## Private package acceptance gate

- authorized packaged launch
- physical microphone wake/listen/transcript/barge-in
- customer-zero workflow
- task-shaped live evidence behavior
- camera/gesture behavior where hardware is present
- backup/restore and bounded soak on the designated target

## Public release gate

- current platform artifacts
- signing/notarization status stated truthfully
- live connector and identity boundaries proven
- public download hash and customer-zero verification
- corrected Cloudflare preview
- explicit operator deployment approval
- post-deploy route, content, and cache verification

Current state: source tree has 337 PASS, 0 FAIL, and 52 DEFERRED across 389 declared commands. Private package acceptance and public release remain on hold.
