# bench-provision

- **Name:** bench-provision
- **Purpose:** Install Kingmaker on an assembled bench unit through the two-key install, so the unit leaves provisioning as a signed installation — origin kits as a family's server with its mesh control plane born at activation, tether nodes enrolled to that origin — with the user-visible act being exactly one copy and one paste.
- **Version:** 0.1 (DRAFT — enters routing only after the prove-gate, per the method-file lifecycle)
- **Resource class:** local-only · bench + the unit · hardware floor: the kit being provisioned

## Preconditions

- `bench-assemble` has passed for this unit and the unit record shows `assembly.burnIn: "pass"`.
- The bench holds the current installation assets: the Ronin Launcher for this platform (it carries the matching hash for the device) and the current npm install command for the kit's line. If either is stale or missing, stop — provisioning with last month's command is how unsigned copies are born.
- Origin kits: the unit has wired Ethernet for provisioning. Tether kits: the ORIGIN this node belongs to exists and is activated (a tether node enrolls to an origin; there is no standalone tether provisioning).

## Inputs

- The unit (serial from the unit record; kit id).
- The Launcher (device-hash half of the two-key system).
- The npm install command (download-and-sign half of the two-key system).
- Tether kits only: the enrollment key minted by the origin installation for this node (scoped `mesh:join`, short-lived — item 16's key store).

## Steps — origin kits

1. **Install the Launcher.** The Launcher goes on first: it carries the matching hash for this device, under the installation's one signer.
2. **Run the one paste.** Input the npm install command. It downloads AND signs as one process — the signed copy forms against the Launcher's device hash. The bench tech watches for the success state only; no keys are handled, shown, or transcribed by hand at any point. If the hash does not match, the copy does not form — that is the anti-spoofing wall working, not a step to work around.
3. **Activate.** Complete activation on the unit. At activation the installation's Headscale control plane comes up ON THIS UNIT (program item 16): config and state under the installation's own state dir, loopback-first, the origin enrolling itself as node #1. There is no separate server, rented or otherwise — the install on the device IS the server.
4. **Confirm the family-server state.** The unit reports itself as the origin: one signer, control plane up, enrollment-key minting available for family devices.
5. **Record provisioning.** Unit record gains `provisioning: { at, tech, method: "two-key", meshControlPlane: "active-on-origin", installSigned: true }`, `shipState: "provisioned"`.

## Steps — tether kits

1. **Install the tether client** from the bench image (assembly step already flashed it; verify version against the current release line).
2. **Enroll to the origin.** Present the origin-minted enrollment key (`mesh:join` scope). The node joins the origin's mesh and appears on the origin as a family device. The node gets NO signer, NO control plane, NO installer of its own.
3. **Confirm the thin state.** The node displays the surface served by the origin and relays input; it holds no family data beyond its enrollment state and caches.
4. **Record provisioning.** Unit record gains `provisioning: { at, tech, method: "tether-enroll", origin: <origin installId>, meshControlPlane: "none-on-node" }`, `shipState: "provisioned"`.

## Verification

- The installed copy is the SIGNED copy: the Launcher's device hash matched during the one-paste install. An install that bypassed the match is not a provisioning — it is a defect (re-provision from step 1).
- Origin: the control plane answers on the unit itself and node #1 is the unit. Tether: the origin lists the node; the node lists no control plane.
- No step in this method ever displays, prints, or writes down key material. A provisioning that required handling a raw key has gone off-method — stop and report.

## Outputs

- A provisioned unit: signed Kingmaker (origin) or an enrolled thin node (tether).
- The unit record updated (`provisioning` block, `shipState: "provisioned"`).
- Next method: `bench-accept` — the exit gate. A unit does not ship on provisioning alone.

## Failure modes

- **Hash mismatch at install:** the signed copy does not form. Do NOT retry with a different command, a manual download, or a copied install from another unit. Check the Launcher is this device's Launcher and the command is current; if both are right and it still fails, the unit is rejected for provisioning (`shipState` stays "assembled", reason recorded) and the failure is reported up — the wall refusing is information, not an obstacle.
- **Activation without the control plane (origin):** provisioning is incomplete. Re-run activation; if the plane still does not come up, reject for provisioning with the reason.
- **Enrollment key expired/refused (tether):** mint a fresh key at the origin (they are short-lived by design) and retry once. A second refusal rejects the pairing, not silently the node — record which side refused.
