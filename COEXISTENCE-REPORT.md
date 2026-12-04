# COEXISTENCE PROOF — Kingmaker-bundled armor vs pre-installed standalone armor

**Requirement:** Robbie, 2026-10-26 12:06 MST — Kingmaker ships WITH the Scripture
Armor architecture; that must not interfere with Scripture Armor already
pre-installed on a device as a standalone. Canonical case: Robbie's Mac —
standalone armor v1.1.1, vaultd as an always-on system LaunchDaemon, its own
identity (seal fp `872e8fa6…`).

**Method:** full shared-surface inventory from both trees' code (standalone =
`~/workspace/scripture-armor-v2/`, the v1.1.1/v4 line; bundled =
`~/workspace/kingmaker-engine-build/src-private/scripture-armor/` + engine
`lib/armor-native.mjs`), then a live two-install simulation on this VM: ONE
shared HOME (the canonical device condition), standalone installed and serving
first, Kingmaker-bundled armor brought up second. All state disposable, under
`/tmp/coex/` (relocated from a deep workspace path — see the path-length finding).

---

## 1. SHARED-SURFACE INVENTORY

| # | Surface | Standalone v1.1.1 | Kingmaker-bundled | Collision? |
|---|---|---|---|---|
| 1 | Identity store dir | `~/.scripture-armor` (`armor.mjs:65-66` `defaultIdentityDir()`) | Engine library: `<state>/armor/identity` (`armor-native.mjs:42-43`). **But the bundled `armor.mjs` default is the identical `~/.scripture-armor`**, and the bundled `launch.mjs`/`vaultd.mjs` bare defaults resolve there too | **YES — at every bare entrypoint** |
| 2 | Daemon (requester) socket | `<identity-dir>/vaultd.sock` | Engine: `<state>/armor/vaultd.sock`, override `ARMOR_VAULTD_SOCKET` (`armor-native.mjs:148`) | Follows #1 — yes when bare |
| 3 | Owner socket + token | Derived beside the requester socket, token file in the store | Derived as `<socket-dir>/owner/<name>.owner` | Follows #2; plus a hard platform limit — see §4 |
| 4 | Service units | macOS LaunchDaemon label `org.ronininc.scripture-vaultd`; Linux `scripture-vaultd.service` / `scripture-vaultd-user.service` | 4.3 installs NO vaultd unit (foreground `launch.mjs` only; Lane C V-10) | No today; Phase 0.2 work must never reuse these names |
| 5 | CLI / PATH names | Bins `scripture-armor`, `scripture-vaultd`; the standalone installer links nothing into `~/.local/bin` (invoked by absolute path) | Bins `kingmaker`, `sol-ghost`, linked into `~/.local/bin` by `install.sh:45-46` | **No** — disjoint names; verified distinct files (below) |
| 6 | Install / file locations | Repo at `$HOME/scripture-armor`; state + `vaultd.log` + registry inside `~/.scripture-armor` | Unit under `~/.local/share/kingmaker-engine` lineage; armor state under `<state>/armor/` (identity, `peers.json`, `provenance.jsonl`, `beacons.jsonl` written by the engine library) | No path overlap **except** #1 |
| 7 | Terms acceptance record | `acceptance.json` inside the identity store | Same mechanism, same filename — in whichever store the invocation points at | Follows #1 |
| 8 | Registry / provenance state | Inside the identity store | Engine-side files under `<state>/armor/` (not the identity dir) | No under the design rule; total under bare invocation |
| 9 | TCP mesh listener | Optional, only when policy sets `estate.mesh_listen` | Same mechanism in the bundled daemon | Policy surface: both could be set to the same address:port → bind collision / estate confusion |
| 10 | Package files (`.scripture`, formats v1–v3 bundled / v4 standalone) | v4 code opens v1–v3 via the legacy branch (Lane B) | Bundled code refuses v4 at header parse | Not an install collision — a package presented to the wrong daemon refuses (proven cryptographically below) |
| 11 | Node runtime | Node ≥24 (v2 fail-closed gate) | Verified v24.22.1 in build scripts | Benign shared dependency; version floor is the only coupling |

**The whole coexistence question reduces to surface #1.** Every other surface
namespaces through the identity dir / socket / state root — and both code lines
share the *identical* default identity dir, `~/.scripture-armor`, while the
engine's own library paths are already correctly namespaced. The engine never
spawns vaultd and never references `launch.mjs` (grep-verified across
`src-private`): the daemon comes up through the shipped launch command, whose
defaults are the standalone's.

## 2. DESIGN RULE (binding on the Phase 0 fold and the Kingmaker launch path)

1. **Kingmaker's bundled armor never runs bare.** Every bundled daemon/CLI
   invocation carries explicit `--identity-dir <state>/armor/identity` and
   `--socket <state>/armor/vaultd.sock` (or `ARMOR_VAULTD_SOCKET`), issued by
   Kingmaker's own launch path. The engine library already computes exactly
   these paths (`armor-native.mjs:42-43,148`).
2. **Defense in depth at the fold:** the converged bundle's `defaultIdentityDir()`
   must not remain `~/.scripture-armor` in the Kingmaker-shipped tree — repoint
   the bundled default to the Kingmaker state geometry, or make a bare bundled
   invocation refuse without an explicit dir. A default that points at another
   product's identity store is the defect, not a usage error.
3. **Service names:** any Kingmaker-installed vaultd supervision uses
   kingmaker-namespaced units (never `org.ronininc.scripture-vaultd` /
   `scripture-vaultd.service`), and Kingmaker never starts/stops/statuses the
   standalone's units.
4. **Kingmaker never writes to `~/.scripture-armor`** — no identity migration,
   no acceptance recording, no registry or log writes in the standalone store.
   (Post-fold this is hard, not courteous: the v4 code auto-migrates pre-v4
   identities on load, so a bare converged invocation against an older
   standalone store would rewrite it.)
5. **Mesh:** the bundled daemon's `estate.mesh_listen` stays unset by default;
   if ever set, it takes a distinct listen address from any standalone config.

## 3. TEST — simulated device, one HOME, standalone first (all outputs verbatim)

Sim: HOME=`/tmp/coex/home`; standalone copied to `~/scripture-armor` in that
HOME and launched the shipped way; bundled tree at
`/tmp/coex/kingmaker-unit/scripture-armor`; bundled state root
`~/.kingmaker-state` standing in for the engine's `<state>`.

**Baseline (standalone):** identity created (v4 store: `kem_pub`/`mldsa_pub`
present), seal fp `e94b27fdcdfc6e0d2492d7391b0295362581c73369853207d354d0403a0eb1c5`,
`identity.json` sha256 `21679f9a641b9045f2ac194ea0c4484349ddf7dce55335f1a8748774cc246b39`,
vaultd serving, PID **28820**, status `ok:true`, `registry_integrity:"ok"`.

**HAZARD PROBE 1 — bundled `launch.mjs`, NO flags, standalone daemon up:**
```
scripture-armor: already running — htch-runtime, 0 issued, 0 pending     (exit 0)
```
The bundled launch found the standalone's daemon on the default socket and
reported it as its own running state (the label is the standalone identity's).
No write occurred in this variant (identity hash unchanged).

**DESIGN-RULE RUN — bundled daemon with explicit engine geometry**
(`--identity-dir ~/.kingmaker-state/armor/identity --socket ~/.kingmaker-state/armor/vaultd.sock`):
- **Standalone untouched and still serving:** status `ok:true`, same seal fp
  `e94b27fd…`, PID 28820 still alive alongside the new daemon, `identity.json`
  sha256 still `21679f9a…` at the end of the run. **PASS**
- **Bundled daemon independent:** status on its own socket `ok:true` with its
  **own** seal fp `8bc61384bf85f201b8eeb7be49979baf74d863f10ad895c55dafa534bb9c8c26`
  (≠ standalone), own registry counters. **PASS**
- **Both CLIs resolve to their own binaries:** the two trees' `armor.mjs` /
  `vaultd.mjs` are distinct files (sha256 prefixes `77e1f74b…` vs `56dbb5b6…`;
  `f5457278…` vs `34b8ca5b…`), and the shipped bin names are disjoint
  (`scripture-armor`/`scripture-vaultd` vs `kingmaker`/`sol-ghost`). **PASS**
- **Kingmaker's armor functions independently:** with both daemons live, a
  package sealed with the bundled code under the bundled identity opened back
  to the exact plaintext (`BUNDLED round-trip plaintext match: true`); the
  standalone identity's attempt to open it was refused
  (`Unsupported state or unable to authenticate data` —
  `STANDALONE recovered bundled plaintext: false`). Cryptographic isolation,
  not a permissions shim. **PASS**

**HAZARD PROBE 2 — standalone daemon stopped, then bundled `launch.mjs` bare:**
```
29272  /usr/bin/node  /tmp/coex/kingmaker-unit/scripture-armor/vaultd.mjs serve
       --identity-dir /tmp/coex/home/.scripture-armor
       --socket       /tmp/coex/home/.scripture-armor/vaultd.sock
```
The bundled binary loaded the standalone's identity and served it (status on the
standalone socket returned seal fp `e94b27fd…`, the standalone's), appending its
daemon log inside the standalone store (`vaultd.log`, 943 B). `identity.json`
itself was not rewritten (hash unchanged) — the takeover is of the daemon role
and the store's live state, which is quite enough. **FAIL — as-shipped defaults
do not coexist; they adopt.**

## 4. FLAGS AND BLOCKERS

- **BLOCKER (gate item): coexistence FAILS at the launch entrypoint as shipped.**
  Proven live, both variants: adoption when the standalone daemon is up
  (Probe 1), full identity takeover when it is down (Probe 2). On the canonical
  device (Robbie's Mac, standalone daemon always-on), the realistic 4.3
  behavior is Probe 1: Kingmaker's armor silently rides the standalone daemon
  and identity — it can even *look* like it works, while the bundled identity
  and registry never exist. The fix is small and known — design-rule items 1+2 —
  but both are REQUIRED: item 1 binds Kingmaker's launch path; item 2 is a code
  change in Lane A's fold. **This gate is RED until both land; the design-rule
  configuration itself is PROVEN green by the test above.**
- **Socket path length (real constraint, observed):** Unix socket paths cap at
  ~107 chars. The bundled owner-socket derivation
  (`<socket-dir>/owner/<name>.owner`) crashed the bundled daemon with
  `listen EINVAL` at a 118-char path (deep sim prefix) after the requester
  socket had already bound. Namespaced geometry must stay short, and the
  bundled installer/doctor should check path length. Not a blocker on real
  devices (short home paths); recorded because the gauntlet's own deep test
  homes on this VM flirt with the same limit.
- **Stop semantics:** `kingmaker stop` never touches vaultd (Lane C G-4). With
  two daemons on a device, the stop proof must name the BUNDLED vaultd as its
  only target — consistent with design-rule item 3.
- Sim fidelity note: the sim ran on Linux with the standalone's `launch.mjs`
  path standing in for its LaunchDaemon (the daemon process, socket, and store
  are identical; the supervisor differs). Nothing in the findings is
  supervisor-specific.
