# WINDOWS TRANSPORT — DESIGN NOTE (Lane C, Phase 0.2)

**Status: DESIGN ONLY.** No code was written, run, or claimed against a
Windows host. Nothing in this note asserts that any option below works
today; each option's open questions are named so the first live Windows
run (plan 9.3, Ramiro's machine, Robbie walking him through it) can
settle them with evidence instead of hope.

## The problem, verified in the source

`~/workspace/scripture-armor-v2/vaultd.mjs` has **no Windows transport
and no platform branching at all**:

- `grep -n "win32|pipe|platform" vaultd.mjs` → zero platform code.
  The control channels are two Node `net.createServer`s bound in
  `serve()` (~lines 3356–3367) to filesystem paths:
  `<identity-dir>/vaultd.sock` (requester) and an owner socket derived
  by `armor.mjs` `ownerSocketFor()` — `<socket-dir>/owner/<base>.owner`
  — plus a per-serve random owner token in a 0600 file beside it
  (`ownerTokenPathFor()`), and 0600 owner-confirm files.
- Clients (`vaultd.mjs` clientMain, `armor.mjs` `daemonRpc` /
  `ownerRpc`, `launch.mjs` `daemonAnswers`) all dial those same path
  strings with `net.createConnection(path)`.
- The transport's security model is therefore **filesystem
  permissions, not the wire**: a 0700 identity directory (serve()
  refuses to start — exit 78, EX_CONFIG — if the socket directory is
  group/world-accessible, ~lines 241–255), 0600 sockets, and the
  owner token file. The requester/owner channel split (FIX 1) assumes
  "can reach the owner socket + read the token file" == the owner.

### Two POSIX assumptions that are part of the transport problem

1. **The private-directory gate itself is POSIX-only.** serve()
   computes `fs.statSync(socketDir).mode & 0o777` and refuses when
   `(mode & 0o077) !== 0`. NTFS has no POSIX mode bits; Node on
   Windows synthesizes stat modes that do not encode the ACL. There
   is no win32 branch, so whether this gate passes, fails-closed
   forever (exit 78 on every start — which the Task Scheduler
   registration would then "restart on failure" up to 999 times), or
   silently means nothing on Windows is **untested and must be
   settled before any transport choice matters**. The gate's intent
   (only the owner may reach the socket directory) is right; its
   mechanism cannot be carried to Windows as written — the Windows
   equivalent is an ACL check (owner-only DACL on the identity dir),
   not a mode check.
2. **`fs.chmodSync(socket, 0o600)` and unlink-based socket cleanup**
   are called on the socket paths (wrapped in try/catch). On a named
   pipe there is no filesystem object to chmod or unlink; these
   become no-ops or errors swallowed by the existing catches — the
   design must not rely on them for Windows security.

## Options

### Option A — Named pipes (`\\.\pipe\…`) for both channels (RECOMMENDED)

Node supports Windows named pipes natively: `server.listen(pipePath)`
and `net.createConnection(pipePath)` with a path of the form
`\\.\pipe\scripture-armor-<…>`. This is the only option that keeps
vaultd's existing architecture intact: same NDJSON-over-stream
protocol, same two-channel split, same client code shape — only the
address derivation (`socketPath`, `ownerSocketFor`) becomes
platform-aware.

- **Naming:** derive pipe names from the identity dir without putting
  secrets in them, e.g. `\\.\pipe\scripture-vaultd.<user-SID-hash>`
  and `\\.\pipe\scripture-vaultd.<user-SID-hash>.owner`, so multiple
  users / installs on one machine don't collide, and the name itself
  doesn't disclose the owner's account name. The exact scheme is an
  implementation decision; the constraint is: unique per owner +
  per install, guessable-but-not-secret (security must not rest on
  the name — see below).
- **Security tradeoffs:**
  - A named pipe's first instance can carry a security descriptor;
    Node does **not** expose pipe ACL control. Node creates pipes
    with default permissions, which historically allow access
    according to the creating session's default DACL — for a process
    running as the owner (the S4U boot task runs in the owner's
    identity), local non-owner users' ability to connect must be
    **tested, not assumed**. This is the option's central open risk.
  - Mitigation already in the design: the **owner token stays** —
    owner acts require presenting the per-serve token read from a
    file in the owner's (ACL'd) identity store, so reaching the
    owner pipe alone is not sufficient for owner acts; the token
    file becomes the real owner-channel gate on Windows.
  - The **requester pipe** needs care: any local process that can
    connect can present packages and read the minimized public
    status. On POSIX this is bounded by the 0700 directory. On
    Windows the bounding must come from somewhere — options are
    (i) verify the connecting client's identity server-side if the
    runtime exposes it (Node does not expose pipe client identity
    directly; a native helper could), or (ii) accept "any local
    authenticated user may use the requester channel" as the
    Windows posture and say so in the README — the requester channel
    by design serves presenters and never serves owner data
    (but see Phase 2.2: pending/dock/full-status are known to be
    over-exposed on the requester channel today — that closure
    becomes a **prerequisite**, not a follow-up, if the Windows
    requester pipe is reachable beyond the owner).
  - Session/logon nuance: pipes created by the boot task (session 0 /
    S4U) vs pipes dialed by the owner's interactive session —
    cross-session pipe reachability and the "current user" segment
    of the pipe namespace must be verified on a live host.
- **State intactness:** registry/identity stay plain files in the
  identity dir (unchanged, cross-platform already). Nothing about
  the pipe carries state, so kill/restart semantics match POSIX:
  stale pipe names are freed when the process dies (no unlink step),
  which is *cleaner* than the socket-file case.

### Option B — Localhost TCP + token on both channels

Bind requester and owner servers to `127.0.0.1` on ephemeral or
configured ports; write the port(s) + a per-serve token to files in
the identity store (the mesh listener already establishes the
precedent of a tokenless-but-signed TCP surface in this codebase —
but that one is estate-authenticated; the local-control case would
need its own).

- **Security tradeoffs (why not recommended as the default):**
  - TCP loopback is reachable by **every local user and every local
    process**, and potentially by browser-driven / sandboxed code
    paths that named pipes and Unix sockets are not exposed to
    (DNS-rebinding/localhost-probing class issues). Both channels
    would then rest **entirely** on tokens — including the requester
    channel, which today needs no credential at all. That means a
    new credential for ordinary requester use, or an unauthenticated
    requester port that any local process can drive (worse than the
    POSIX baseline in a way that must not ship silently).
  - Port discovery files in the identity store re-introduce the
    filesystem gate as the real security boundary anyway — at which
    point the design has TCP's exposure with none of its benefits
    over Option A.
  - Firewall/EDR prompts and "listening socket" optics on a security
    product whose doctrine is sight-over-strike and minimal surface.
- **Where it could still win:** if the live test shows Node named
  pipes cannot be ACL-bounded acceptably and no native helper is
  acceptable, TCP + mandatory tokens on **both** channels is the
  fallback — with the requester-channel token treated as a breaking
  protocol change and documented as such.

### Option C — Keep Unix-domain sockets; rely on Node's Windows AF_UNIX

Modern Windows (10 1803+) has AF_UNIX, and current Node on Windows
may carry `net` socket-path usage over it. This is the
zero-code-change hope the installer report already names as
"untested."

- **Security tradeoffs:** if it works, the filesystem model survives
  almost intact (socket file inside the identity dir, ACLs instead of
  modes) — except the mode-bit startup gate (problem 1 above) still
  has no NTFS meaning, and socket-file permissions under AF_UNIX on
  Windows follow the containing directory's ACL in ways that need
  live verification.
- **Why not the plan of record:** "may work, unverified" is how the
  tree got a Windows installer whose daemon step is labeled
  UNVERIFIED. AF_UNIX behavior (path length limits, abstract vs
  filesystem namespace, cleanup of stale socket files after a kill —
  POSIX vaultd unlinks before listen; a crashed-then-restarted
  daemon under a supervisor does the same) differs enough that even
  a successful first live run needs the kill/restart case proven
  separately. Worth **testing first** on the live host because if it
  passes the full drill (start → status → kill → supervisor restart
  → owner act) it is the smallest delta — but the design should be
  ready to fall back to Option A, and the acceptance must not be
  declared on AF_UNIX without that drill.

### Option D — Native service host / helper (WinSW, NSSM, a compiled shim)

A service-host binary could create ACL'd pipes, register a true SCM
service, and hand vaultd its handles.

- **Rejected for 0.2:** no such binary ships anywhere in this
  ecosystem (verified by the multiplatform harvest and re-confirmed
  by the absence of any such file in the trees Lane C read); adding
  a third-party binary to a security product's install path is a
  vetting/supply-chain decision above this lane, and it still
  doesn't remove the need to choose A/B/C for the channel itself.

## Recommendation

1. **On the first live Windows host, test in this order:** (i) the
   POSIX mode-gate question (does serve() even start?); (ii) Option
   C as-is (smallest delta) with the full kill/restart/owner-act
   drill; (iii) if C fails any step, implement **Option A (named
   pipes)** as the Windows transport — platform-aware address
   derivation in `armor.mjs`/`vaultd.mjs`, owner token retained as
   the owner-channel gate, requester-pipe reachability explicitly
   measured and written into the README either way.
2. **Regardless of option:** replace the POSIX mode-bit gate with a
   per-platform privacy check whose Windows form is an ACL assertion
   on the identity directory, and keep exit-78 semantics for "this
   configuration cannot be fixed by restarting" — then teach the
   Windows supervisor the same respect systemd gets (Task Scheduler
   cannot filter by exit code; the honest Windows equivalent is a
   bounded restart count plus the failure printed, which the current
   999×1-minute registration does **not** provide — see the gap
   table in SERVICE-REPORT.md).
3. Phase 2.2's owner-gating closures are a prerequisite for calling
   any Windows transport "proven" if the chosen transport's
   requester channel is reachable by non-owner local users.

**OD flags:** none raised by this note. It chooses no mesh host
(OD-4) and touches no signing/enrollment (OD-5).
