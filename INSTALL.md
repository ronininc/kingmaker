# K Office — install, entitlement, update

## K Office is its own product

K Office is a standalone product, the way Scripture Armor is: it works **with** Kingmaker but is
not part of Kingmaker. K Office has its own program (`bin/k-office.mjs` in this repo), its own
install command (below), and its own update path (the release manifest `k-office.release/1`,
built by `scripts/build-release.mjs` — never a Kingmaker payload, never a Kingmaker release).
Kingmaker is not required to be installed by K Office's installer, and K Office is not required
by Kingmaker's installer; neither installs, updates, or removes the other. They interoperate
over the wires they have always used — the CRM and the dock, the office folder's seat tokens and
ledger, and the `kingmaker_office` tool surface — and a Kingmaker host can still adopt this same
package as a companion (`ronin.addon/1`, `lib/register.mjs`) when one is present. Same office,
two doors; the product stands on its own.

## The install command

Once the owner publishes the shim (publishing is the owner's act — it has **not** happened yet),
one copy-paste command installs K Office or updates it:

```
npx @ronininc/k-office@latest
```

(or `npm install -g @ronininc/k-office@latest`, then `k-office-install`.) Nothing about a
version is baked into the shim: every run resolves the latest `k-office.release/1` manifest
first and works from it.

**The two keys** (the house pattern, proven by the Kingmaker shim). Key one is the Launcher: at
activation it writes the device record (`kingmaker.device/1` — device id + device hash) on that
machine. Key two is the install command itself: when a release is cut for ONE device (its
manifest carries `deviceBinding.deviceHash`), the shim compares the record's hash **before
fetching a single part** — a command pasted on the wrong machine dies there. A release with no
device binding is release-wide, and the shim says so out loud.

## The entitlement gate — K Office is a paid surface

The two-key gate opens the door; the Phase 4 entitlement gate decides whether K Office may be
installed at all. Before any part is fetched, the shim verifies an **active K Office entitlement
record** for this installation, with the same verifier discipline as `lib/entitlement.mjs`:

- the envelope (`ronin.entitlement/1`, ES256) must verify against the pinned install-cert public
  key;
- its `sku` must be `addon.k-office`;
- it must be bound to **this** installation (the office's recorded identity, or the Launcher
  device record's values) and carry an expiry in the future;
- it must not be revoked: the office folder's local kill list, or the update host's
  `/cert-status` answer (cached with the 3-day offline grace; silence past grace fails closed).

The entitlement is presented with `--entitlement <file>` (or `$K_OFFICE_ENTITLEMENT`), or read
from the office folder's stored `entitlement.json` on a re-install/update. A presented
entitlement is stored as the office's `entitlement.json` (0600) on a successful install, so
updates re-verify the same record. **No active record — or a forged, expired, wrong-device, or
revoked one — and the shim refuses cleanly (exit 4) and installs nothing.** The entitlement is
issued by the seller against payment taken elsewhere; the shim takes no payment and creates no
entitlement. The owner never uses this lane: on the owner's own machine the owner grant
(`node install/install.mjs adopt --owner`, `lib/owner-grant.mjs`) is the path, exactly as before.

## The update sequence — verify before swap

An update (and a fresh install) runs in this order, and a failure at any step before the swap
leaves the running install byte-for-byte untouched:

1. Resolve the latest release manifest; check the unit exists.
2. **Device gate** — device-cut manifest vs the Launcher's device record.
3. **Entitlement gate** — as above.
4. Diff the manifest against the recorded install state; fetch **only the parts containing
   changed files**, verifying each part's SHA-256 on arrival.
5. Slice every changed file out of the parts, stage it, and verify **every staged file's**
   SHA-256 against the manifest. Any mismatch aborts here — nothing has been applied.
6. Swap: copy the verified files into the install root, drop removed files. (A fresh install
   instead runs the unit's own `install.sh` / `install.ps1` over the fully verified tree.)
7. Re-verify the end state on disk against the manifest; only then record the new install
   state. The shim also writes the install receipt (unsigned, labeled unsigned — the
   installation's signer seals it at activation; the shim never fakes a signature).

The install root holds program files only. The office folder (seat tokens, office ledger,
entitlement, owner grant, office secret) is per-install state — no install or update ever
writes, moves, or deletes it.

## Running the office standalone

```
k-office status [--office <dir>]    access (owner / entitled / locked) + office counts
k-office seats  [--office <dir>]    the seat registry, with live token counts
k-office tokens [--office <dir>]    minted seat tokens by state (metadata only)
k-office tool kingmaker_office '{"view":"seats"}'
k-office run [--once]               the daemon runner (needs K_OFFICE_SEAT_TOKEN — Kingmaker
                                    mints the token; the runner never does)
```

Office folder: `--office`, else `$K_OFFICE_DIR`, else the office's default home (Kingmaker's
`Files/Office`, per `lib/host-home.mjs`) — the state stays where it has always lived, so the
standalone program and a host-adopted companion are the same office.

Testing/support seams (unset in normal use): `K_OFFICE_RELEASE_DIR` (a local release directory
in the release layout, instead of GitHub), `K_OFFICE_HOME` (the shim's state dir),
`K_OFFICE_DEVICE_RECORD`, `K_OFFICE_CERT_KEY` (the entitlement pin — tests point it at test
keys), `K_OFFICE_CERT_STATUS_URL` / `K_OFFICE_CERT_STATUS_KEY` (the update host, when the
seller's flow provides one), `K_OFFICE_PLATFORM`. `install --dry-run` runs every gate and
verifies every hash, then stops before the swap and writes no state.
