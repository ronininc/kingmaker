# Headscale application traffic — Scripture Armor v4

Headscale and WireGuard continue to carry packets as before, including their ordinary
control-plane protocols. Do not describe them as natively post-quantum. Kingmaker's
enrolled flow exchange now requires the signed, separately installed Scripture Armor
PQC wrap module, authenticated through the existing Armor connection. X25519 +
ML-KEM-768 establish the envelope key, ChaCha20-Poly1305 encrypts the content, and
Ed25519 + ML-DSA-65 authenticate both endpoints against enrolled public blocks.

A receiver explicitly configured for a particular enrolled flow peer uses
`createArmorEgress({state}).serveFlow(peerName, {host, port, onPacket})`.
Bind only to the intended mesh interface, or loopback for testing. The caller remains
responsible for enrollment, application authorization and the handler's side effects.
The client uses the existing enrolled `flowExchange` entry point. Each connection
has a new random challenge, a sealed request, and a sealed reply tied to the same
challenge, request ID and request digest. Only an authenticated reply is marked
verified. The previous classical flow listener is incompatible: both endpoints
must upgrade together. There is no legacy fallback. No live listeners are started
by importing the module. Package/relay egress also requires both peer key pins.

The existing resolver mesh handoff uses the public Scripture Armor v4 format.
Its bundle reader now checks the claimed fingerprints against the actual verified
keys, requires the correct hybrid algorithm, and pins both signer fingerprints in
both resolver directions. Neither change rotates Headscale keys or changes ACLs.

Proof: `node --test test/mesh-pqc-flow.test.mjs test/armor-connection.test.mjs`.
This exercises real crypto and two disposable identities over TCP loopback, not
distributed physical nodes. Release approval requires real two-node Headscale
acceptance including older-node refusal, authorized application handlers,
installed versions, signed artifacts and rollback planning. No network-wide,
control-plane, DERP, or physical-device PQC claim follows from these tests alone.
