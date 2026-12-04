# Kernel lane — DESIGN (designed-only beyond the shipped observation proof)

Status key: **[SHIPPED]** = in this package and proven from it ·
**[DESIGNED]** = architecture recorded here, not built, not claimed.

Robbie's direction (2026-10-24): on Linux the product has access to the
kernel by default, so it should be *more* capable there — Scripture Armor
wrapping the kernel boundary, the governance spine seeing and enforcing
below userspace. This document maps that lane with the same discipline as
every other surface: what is proven is labeled shipped; the rest is design.

## What the kernel boundary gives the governance spine [mapping]

- **Ground-truth evidence.** Userspace audit logs record what processes
  *report*; syscall tracepoints record what they *did*. execve/connect/
  openat events, hash-chained into the existing audit chain, make the
  record tamper-evident below the layer a compromised process controls.
- **Egress enforcement below userspace.** A process can lie to a proxy,
  a firewall rule in userspace config can be edited by the same uid —
  a tc/XDP program or a cgroup-attached BPF egress filter is enforced by
  the kernel on every packet, and BPF-LSM hooks (`bpf` in the LSM list)
  can mediate socket/connect and file access at the syscall's point of
  no return.
- **Armor at the kernel boundary.** The armor's cells already contain via
  namespaces/chroot from userspace. The kernel lane wraps the boundary
  itself: sealed policy (armor-wrapped, hash-verified by the privileged
  loader before attach), signed BPF objects (the kernel verifies a
  signature chain the loader presents — `bpf` program load under a
  measured policy), and keys kept in the kernel keyring so sealed
  payloads for kernel components never sit in userspace memory.
- **Containment that cannot be talked out of.** cgroup v2 membership +
  LSM mediation follows the process tree; a cell that escapes its
  userspace supervisor still lives inside its cgroup and its LSM policy.

## Shipped in this package [SHIPPED]

- `kernel-probe.mjs` — per-machine truthful capability state (caps, BTF,
  bpffs, tracepoints, LSMs, cgroups, audit, namespaces). No side effects.
- `km_observe.bpf.c` + `km-load.c` + prebuilt object/loader — an
  **observation-only** eBPF component: execve + connect tracepoint
  counters, asserted against real activity by `prove.sh` wherever the
  kernel accepts the load. It decides nothing and blocks nothing.
- The governed activation harness (`prove.sh` + `kernel-event.mjs`):
  the object's sha256 is verified against `MANIFEST.sha256` before any
  load, activation is the owner's explicit root act, and every attempt —
  success or refusal — is appended as a hash-chained event record.

**Build-environment verdict (2026-10-24, recorded with evidence):** the
object compiles clean and the harness runs end-to-end, but the load
itself was **refused by this build container's own boundary**: the
process holds CAP_BPF + CAP_SYS_ADMIN, yet runs under seccomp mode 2
(4 filters) and a bare `BPF_MAP_CREATE` returns EPERM — the `bpf()`
syscall is filtered before the kernel's own checks, and tracefs is not
mounted either. The refusal was recorded verbatim in the hash-chained
event log (an `ok:false` record — the chain records truth, not success
theater). Consequence, stated plainly: the observation load is
**proven at first activation on a real Linux host** (bare metal or a
full VM — the owner's `sudo surface/kernel/prove.sh`), and it is NOT
part of the install's required path: nothing in the engine, armor, or
surfaces depends on it. On systems where the kernel refuses for real
reasons (no CAP_BPF, lockdown, policy), the loader prints the refusal
the same way — the lane reports, never fakes.
- The armor daemon's posture is designed for this lane: the daemon is
  the component that would hold CAP_BPF in a dedicated systemd service
  (below), so no general-purpose process needs the privilege.

## Designed, not shipped [DESIGNED]

1. **Evidence feed** — ring-buffer stream of execve/connect/openat
   events from the observation programs into the daemon, folded into
   the audit chain as kernel-attested entries (marked by source, with
   the userspace chain cross-checking sequence continuity).
2. **Egress mediation** — cgroup-v2-attached BPF egress allowlist per
   cell + BPF-LSM `socket_connect` mediation for the estate's processes;
   policy arrives armor-sealed and is verified before attach; default
   posture is the armor's: refuse-by-name rather than degrade.
3. **Privileged loader service** — a systemd unit (`kingmaker-kernel.service`)
   holding only the needed capabilities
   (`CAP_BPF CAP_SYS_ADMIN CAP_NET_ADMIN`), `ProtectSystem=strict`,
   `PrivateUsers`, no new privileges beyond its capability set, loading
   signed objects at boot and exposing only a status socket to the
   unprivileged daemon. Userspace Kingmaker never runs with CAP_BPF.
4. **Kernel-component sealing** — armor-wrapped configuration and key
   material for kernel components, unwrapped only inside the loader
   service and passed to the kernel (keyring / map initial values),
   never written to disk in the clear.
5. **Module policy** — loadable modules are the widest door in the lane:
   the designed posture is *no custom modules in the product* (eBPF
   only, verified by the kernel itself), with module-load events from
   the audit subsystem watched as evidence.

## Licensing note (recorded, for the lane's own record)

eBPF programs that use GPL-only kernel helpers must carry a
GPL-compatible license declaration — the shipped observation program
declares `GPL` for exactly that kernel-mechanical reason (nearly every
production eBPF program in the industry does the same). The declaration
covers the in-kernel program; it does not change the license of the
engine, the armor, or any userspace component. Flagged here so the
fact is on record rather than discovered later.

## Windows contrast (plain)

There is **no equivalent open kernel lane on Windows** in this product:
no eBPF/LSM path is shipped, designed-in, or claimed. (Microsoft's
eBPF-for-Windows exists as a project; it is not part of Robbie's stack
and driver-adjacent work on Windows is gated by HVCI/driver-signing
rules this package does not touch.) Windows gets the governed-equivalent
labeling used by the other surfaces — what is proven is stated, what is
absent is named — and never a pretend kernel story.
