# Kingmaker per-install identity on macOS

Starting with Kingmaker 4.6.0, the matching Ronin Launcher runs the sealed
KingmakerInstallIdentity helper after the candidate has been placed and passed
the pinned signature and version readback. It runs before the successful
installation receipt. If identity proof fails, the placement restores the
previous app. The helper cannot start the app, a model, or contact a service.

On macOS 26 or newer with Secure Enclave, Kingmaker generates ML-DSA-65 and
ML-KEM-768 keys locally. It files only Secure Enclave-wrapped references in the
non-synchronizing Keychain. Launcher stores only public fingerprints. Updating
in the same location uses the existing keys; missing/replaced keys do not
silently overwrite the pin. Moving or copying the app is not enrollment.
Launcher uses a fresh random challenge and verifies both the signature and
possession of the KEM private key. This contract is local installation
identity, not proof that a phone or mesh node is enrolled.

Before signing the standalone bundle, run
`scripts/build-install-identity.sh /absolute/path/Kingmaker.app`. Sign
`Contents/MacOS/KingmakerInstallIdentity` first with the pinned Developer ID and
hardened runtime, then sign the outer app, notarize, and staple. Never ship a
helper compiled with `INSTALL_IDENTITY_QA`. macOS below 26 does not provide these
native primitives; it must not receive a false pairing success.

QA compiles the same helper source with `INSTALL_IDENTITY_QA` and gives it only
a dedicated temporary Keychain. The matching Launcher command is
`cargo test --release --lib install_identity::tests -- --include-ignored`
with `KM_QA_HELPER` and `KM_QA_KEYCHAIN` set to the temporary paths. This covers
two keys, process restart, update persistence, tampering, wrong pin, replay and
missing keys. It does not authorize a release. Test the exact signed and
notarized pair through clean Launcher installs before promoting the feed.
