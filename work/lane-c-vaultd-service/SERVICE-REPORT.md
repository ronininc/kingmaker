# SERVICE-REPORT — Lane C: vaultd as a supervised service (Phase 0.2)

**Lane:** C · **Scope honored:** read-only on every source tree; nothing
installed, enabled, started, or changed on this machine; no GitHub
access; drafts live only in this lane directory.
**Trees read (files themselves, not just reports):**
`~/workspace/scripture-armor-v2/{linux,mac,windows}/` (all 9 files),
`vaultd.mjs` (serve/client/socket/exit paths), `armor.mjs` (owner-channel
path derivation), `launch.mjs`, the tree's `README.md` service sections,
`DEFAULT-DAEMON-REPORT.md`, `MULTIPLATFORM-INSTALLER-REPORT.md`,
`CORRECTION-2026-10-26.md`, `PUSH-TO-PRODUCTION-2026-10-26.md`;
engine: `kingmaker-engine-build/src-private/lib/background.mjs` (full
file), `lib/cli.mjs` (`cmdStop`, `cmdBackground`), the original pattern
`src-private/solomon/desktop/linux/solomon.service`; shipping layout:
`src-private/scripture-armor/` and Lane A's
`work/lane-a-armor-fold/merged/scripture-armor/` listings.

---

## 1. Headline — where the drift left 0.2

The plan's premise ("vaultd runs only while a foreground `launch.mjs`
lives; no systemd unit, launchd plist, or Task Scheduler entry anywhere
in the armor tree") is **stale on all three platforms**. The service
layer is **mostly built in the public-line tree** — but **none of it is
in the 4.4 shipping layout yet**, and **no platform has a complete
acceptance proof**. Rough accounting:

- **macOS: BUILT + production-merged + live-proven in equivalent form**
  (system LaunchDaemon; the conversion ran on Robbie's Mac 2026-10-25).
  Residual: the across-reboot proof for the *scripted* install, and one
  parity asymmetry found below (§3, G-3).
- **Linux: BUILT locally, verified short of a live system install**
  (render + `systemd-analyze verify` + live ExecStart/health-gate/
  exit-78 proofs recorded in CORRECTION-2026-10-26). **Not pushed to
  production** — `PUSH-TO-PRODUCTION-2026-10-26.md` explicitly excludes
  `linux/` from the 2026-10-26 production push (only `airlock.mjs` +
  `vaultd.mjs` went; the macOS material had been merged earlier at
  `b5546b26`).
- **Windows: WRITTEN, never run; the daemon itself cannot be claimed to
  work there** — the registration (Task Scheduler boot task) exists in
  one PowerShell file, but vaultd has no Windows transport, and this
  lane found a second, earlier blocker (§3, G-1b).
- **Engine background-enable (acceptance d): ABSENT off macOS** — the
  plan's claim about `lib/background.mjs` is **verified true** (§2).
- **Shipping layout: ABSENT** — `src-private/scripture-armor/` (and
  Lane A's merged copy as listed at lane time) contains **no
  `linux/`, `mac/`, or `windows/` directory at all**. Per the plan's
  own house rule (proof counts only in the shipping layout), 0.2
  cannot close until the fold carries the installer trees in.

`launch.mjs` still exists and still serves vaultd in the foreground —
now as the manual/dev path the installers themselves point to, not the
only path.

---

## 2. Inventory — what actually exists (file evidence)

### Linux — `scripture-armor-v2/linux/` (4 files)
| File | What it is (verified by reading) |
|---|---|
| `scripture-vaultd.service` | **System** systemd unit template. `Type=exec`, `User=__OWNER_USER__`, `ExecStart=<node> vaultd.mjs serve --identity-dir … --socket …/vaultd.sock`, health gate in `ExecStartPost` (30×1s poll of `vaultd.mjs status`), `TimeoutStartSec=60`, `Restart=always`, `RestartSec=5`, **`RestartPreventExitStatus=78`**, `KillMode=mixed`, `TimeoutStopSec=30`, `LimitNOFILE=65536`, log appended to owner's log file, hardening block (`NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=full`, `ProtectControlGroups`, `ProtectKernelModules`, `ProtectKernelTunables`, `RestrictSUIDSGID`, `LockPersonality`; `ProtectHome` deliberately absent — header explains: it would hide the owner's identity store). `WantedBy=multi-user.target`. Header documents adoption from + divergences from `solomon.service`. |
| `scripture-vaultd-user.service` | Per-user **twin** template (fallback): same ExecStart, health gate, `Restart=always`, `RestartPreventExitStatus=78`, `KillMode=mixed`; **no hardening block, no `User=`**; header carries the `loginctl enable-linger` recipe and labels itself NOT the default. `WantedBy=default.target`. |
| `install-daemon.sh` | Renders the per-mode template, installs system unit to `/etc/systemd/system` (root-only; daemon-reload, enable, restart/start) or user unit to `~/.config/systemd/user`; **backup-never-delete** migration of a pre-existing user unit (`.user-unit-backup`); `verify_started()` = unit active **AND** vaultd's own status answering as the owner (runuser/sudo probe); designated-host = mask sleep/suspend/hibernate/hybrid-sleep targets, printed with revert; `--render-only` supported; fails loudly on non-systemd hosts. |
| `install-armor.sh` | Standard install: refuse-root guard, Node ≥ 24 gate, identity create/load, then the daemon step via sudo'd helper. Flags: `--designated-host`, `--user-service` (alias `--user-agent`), `--no-daemon`; `SCRIPTURE_ARMOR_DAEMON` maps macOS values onto `service|user|off`. |

### macOS — `scripture-armor-v2/mac/` (4 files; `breach-scan.sh` is the read-only scanner, not service material)
| File | What it is (verified by reading) |
|---|---|
| `org.ronininc.scripture-vaultd.plist` | **One template, two postures.** Label `org.ronininc.scripture-vaultd`; `__USERNAME_ENTRY__` placeholder present only in daemon mode; ProgramArguments = `vaultd.mjs serve --identity-dir … --socket …`; `RunAtLoad=true`, **`KeepAlive=true` (unconditional)**, `ThrottleInterval=10`; HOME/PATH env; log to `~/Library/Logs/scripture-vaultd.launchd.log`. |
| `install-daemon.sh` | `--mode daemon` (default): root-only, installs rendered plist to **`/Library/LaunchDaemons/` (a system LaunchDaemon)**, `UserName` = owner so it runs as the owner against the owner's store; boots out + **backs up (never deletes)** an existing per-user agent plist (`.agent-backup`); `bootstrap system` + `enable` + `kickstart -k`; `--designated-host` → `pmset -a disablesleep 1`, printed with revert. `--mode agent`: per-user LaunchAgent in `~/Library/LaunchAgents/`, explicitly labeled fallback (login-level). `--render-only` supported. **No post-install health/status verification step** (contrast: Linux helper has `verify_started()`; the macOS proof on record is the render+plistlib parse in DEFAULT-DAEMON-REPORT). |
| `install-armor.sh` | Standard install: refuse-root, Node ≥ 24, identity, then sudo'd daemon step; `--designated-host`, `--user-agent` (fallback), `--no-daemon`; loud failure with named fallbacks. |

**Answer to the task's direct question:** the plist is a **system
LaunchDaemon by default** (installed to `/Library/LaunchDaemons`,
bootstrapped into the system domain, starts at boot before login,
survives logout), running **as the owner user** via the rendered
`UserName` key. The per-user LaunchAgent is the same template rendered
without `UserName`, only in the explicit fallback mode.

### Windows — `scripture-armor-v2/windows/` (1 file)
| File | What it is (verified by reading) |
|---|---|
| `install-armor.ps1` | **The entire Windows surface — there is no `install-daemon.ps1`, no unit/task template file, no control script.** Identity step, then registration of the **`ScriptureArmorVaultd` Task Scheduler boot task**: `New-ScheduledTaskTrigger -AtStartup`, principal **S4U, RunLevel Highest** (runs as owner, no stored password), `RestartCount 999`, `RestartInterval 1 min`, `ExecutionTimeLimit` zero, `MultipleInstances IgnoreNew`; task started immediately. Fallback `-UserTask` → `ScriptureArmorVaultdLogon` (AtLogOn, Interactive, Limited). `-NoDaemon` opt-out; `-DesignatedHost` → `powercfg` AC standby/hibernate to never, previous standby value read best-effort for the printed revert. Pre-existing logon task is **exported to XML backup before unregistering**. Header + runtime output honestly label: NOT RUN ON WINDOWS; vaultd socket transport unverified. |

### The daemon contract the units depend on — `vaultd.mjs`
- **Exit 78 (EX_CONFIG) — VERIFIED PRESENT**, `serve()` lines 250–254
  (non-private socket directory) and 261–262 (no identity in store),
  each with a comment naming the systemd contract. These were the only
  two configuration-class startup refusals converted; the push record
  confirms the exit-78 lines rode into production inside the
  2026-10-26 `vaultd.mjs` push.
- **State on disk:** identity in the identity dir (unchanged by
  restart → seal fingerprint stable by construction); `registry.json`
  in the identity dir, 0600, **atomically rewritten** (tmp+rename) and
  **HMAC-tagged** (tamper = entries untrusted, fail-closed). An offline
  issuance outbox (`registry-outbox.jsonl`) also persists.
- **Pending queue: IN-MEMORY ONLY** — `const pending = new Map()` in
  serve(). On SIGTERM/SIGINT the shutdown handler **releases every
  pending's registry claim** (release ≠ consumption) and clears the
  map; presenters must re-present after a restart. Pendings also live
  under a 120 s default approval window, so by design no pending can
  outlive a reboot anyway.
- **Channels:** requester socket + owner socket (0600, owner-token
  file 0600, token rotates per serve), both Unix-domain paths inside/
  beside the identity store. SIGTERM/SIGINT → clean shutdown handler
  (reaps cells by process group, SIGTERMs airlock docks, closes mesh
  listener, unlinks sockets + token, exit 0).

### Engine side — `kingmaker-engine-build/src-private/lib/background.mjs`
**Plan claim VERIFIED TRUE, in full.** The file's own header: "The
supported macOS background path: register Kingmaker.app itself as a
Login Item through SMAppService." Implementation: searches only for
`Kingmaker.app` bundles (`Contents/MacOS/Kingmaker`), drives
`/usr/bin/open -W -n <app> --args --background-<action>`, reads a JSON
result file. **No `process.platform` branch anywhere in the file.**
On Linux/Windows `findKingmakerExecutable()` finds no `.app` and
`runBackgroundCommand()` returns `{ok:false, status:'not-installed'}` —
background enable/disable/status are macOS-only in fact, not just in
documentation. Wired door: `kingmaker background [status|enable|disable]`
in `lib/cli.mjs` (`cmdBackground`; `disable` also runs `cmdStop`).

---

## 3. Verified-vs-claimed table

| # | Claim (source) | Verdict | File evidence |
|---|---|---|---|
| V-1 | "No systemd unit, launchd plist, or Task Scheduler entry exists anywhere in the armor tree" (BUILD-PLAN 0.2) | **FALSE — drifted** | All three exist in `scripture-armor-v2/{linux,mac,windows}/` (inventory §2). |
| V-2 | systemd unit carries `RestartPreventExitStatus=78` matching vaultd's exit-78 refusals (tasking; CORRECTION) | **TRUE, both halves** | `RestartPreventExitStatus=78` in **both** Linux unit templates; `process.exit(78)` at `vaultd.mjs`:254 and :262, for exactly the two refusals the unit header names (non-private socket dir; no identity). |
| V-3 | macOS default = system LaunchDaemon, merged to production (DEFAULT-DAEMON-REPORT) | **TRUE as to the file + posture; production state per report** | Plist template + `install-daemon.sh --mode daemon` installs to `/Library/LaunchDaemons`, system domain bootstrap. (Merge to `b5546b26` is the report's record; this lane did no GitHub access to re-verify.) |
| V-4 | Linux systemd parity "verified locally" (MULTIPLATFORM report) | **TRUE with its own stated limits** | CORRECTION records: renders OK, `systemd-analyze verify` exit 0 on both units, live ExecStart + verbatim ExecStartPost exited 0 against a throwaway identity, status answered `ok`, exit-78 proof run. **Never a live `systemctl` install** (deliberately, shared box). So: verified at render/verifier/ExecStart level, NOT at installed-service level. The MULTIPLATFORM report's earliest render claims (single template, `RestartSec=10`) are **superseded** by CORRECTION (two templates, `RestartSec=5`, hardening, health gate) — the current files match CORRECTION, not the original report text. |
| V-5 | Windows "written but NOT proven" (MULTIPLATFORM report) | **TRUE — and understated** | Single `.ps1`, never executed (no `pwsh` on the VM; no Windows host); the script itself prints the NOT RUN label. Understated because of G-1b below: even a perfect installer run leaves a daemon whose startup path contains POSIX-only logic with no win32 branch. |
| V-6 | "vaultd.mjs has NO Windows transport (Unix-domain socket only)" (tasking; reports) | **TRUE** | Zero `win32`/`pipe`/`platform` code in `vaultd.mjs`; both control channels are `net` servers on filesystem paths; clients dial path strings. Design note: `WINDOWS-TRANSPORT-DESIGN.md`. |
| V-7 | "`lib/background.mjs` is macOS-only" (plan, platform audit §2) | **TRUE** | Full-file read (§2): SMAppService/Login Item, `.app`-only discovery, `/usr/bin/open`; no platform branch. |
| V-8 | Linux unit "corrected against solomon.service" (CORRECTION) | **TRUE** | Original present at `src-private/solomon/desktop/linux/solomon.service` (`Type=exec`, `ExecStartPost … --wait-healthy`, `RestartPreventExitStatus=78` all present there); armor unit header + CORRECTION enumerate adopted vs diverged lines, and the files match that enumeration (divergences are owner-binding ones: `User=`=owner not a service account, no `ProtectHome`, `TimeoutStartSec=60` not 330, file logging not journal). |
| V-9 | Exit-78 is in production vaultd (PUSH-TO-PRODUCTION ride-along disclosure) | **CONSISTENT with local tree** | Disclosure names local lines 250–262 as the pushed bytes; the local file this lane read has exactly those lines. (Remote not re-read — no GitHub lane in this pass, per rules.) |
| V-10 | Service material is part of the (merged) shipping tree | **FALSE** | `src-private/scripture-armor/` and Lane A's merged copy contain no `linux/`, `mac/`, `windows/` dirs; the 4.3 package installers (`pkg-linux/install.sh`, `pkg-windows/install.ps1`) contain zero service/vaultd references. All service material lives only in the public-line tree. |

---

## 4. Gap analysis vs Phase 0.2 acceptance

Acceptance text (BUILD-PLAN 0.2): *fresh install in the shipping
layout → reboot (or service-kill) → daemon is back, identity seal
fingerprint unchanged, pending queue and registry intact;
`kingmaker stop` still reaps everything it owns and nothing it
doesn't; plus 0.2's build text: owner start/stop/status through the
shipped doors; engine background-enable Linux/Windows equivalents.*

| ID | Acceptance element | State | Evidence / reasoning |
|---|---|---|---|
| G-1a | (a) Reboot/kill → daemon back — **Linux** | **PARTIAL** | Unit + installer built; restart machinery is real (`Restart=always`, enabled for `multi-user.target`, health-gated start, exit-78 carve-out). Missing: any live installed-service reboot/kill proof (none exists on record — install was deliberately never run), and the whole element in the shipping layout (V-10). |
| G-1a′ | (a) — **macOS** | **PARTIAL (closest to done)** | System LaunchDaemon built + production-merged; an equivalent daemon was live-installed on Robbie's Mac 2026-10-25. Still open on record: the scripted install's own across-reboot proof (DEFAULT-DAEMON-REPORT lists it as the standing open item). |
| G-1a″ | (a) — **Windows** | **ABSENT (as a proven element)** | Registration file exists; daemon return-after-reboot cannot be claimed while the transport and the startup gate are unproven (G-1b). |
| G-1b | (a) sub-blocker — **vaultd startup on Windows** | **ABSENT — NEW FINDING beyond the known transport gap** | serve()'s private-directory gate is POSIX mode-bit logic (`stat.mode & 0o077`, `vaultd.mjs` ~242–255) with no win32 equivalent/branch; NTFS has no mode bits, so the gate's Windows behavior is undefined-by-code and untested. If it trips, vaultd exits 78 on every start — and unlike systemd, the Task Scheduler registration has no exit-code filter: 999 restarts at 1-minute intervals of a daemon that can never start. Any Windows transport work (design note) must settle this gate first. |
| G-1c | (a) Identity seal fingerprint unchanged | **EXISTS (by construction; proof is platform drills above)** | Identity is a file store the daemon only loads; no installer touches key material beyond ensuring the 0700 dir. Fingerprint stability follows from the store design (`vaultd.mjs` status reports `seal_fp` from the loaded identity). The acceptance *drill* hasn't been run per-platform in the shipping layout. |
| G-1d | (a) Registry intact | **EXISTS (mechanism) / PARTIAL (as acceptance)** | `registry.json`: disk-persisted, atomic rewrite, HMAC integrity (fail-closed on tamper), survives restart by design; installers never touch it. Needs the shipping-layout drill to close as acceptance. |
| G-1e | (a) Pending queue intact | **PARTIAL — acceptance wording vs daemon design CONFLICT, flag for coordinator** | The pending queue is **in-memory only** and is *deliberately* dissolved on shutdown (claims released, not consumed; packages may pend again). Literally read, "queue intact" after reboot/kill **cannot pass and should not** — a killed daemon's pendings expiring is the safe behavior (120 s approval window). Recommended acceptance rewording: *"registry intact; no registry claim consumed or orphaned by the restart; a pre-kill pending can be re-presented and approved after the daemon returns."* That reworded element is EXISTS-by-design, drill pending. Do not "fix" this by persisting pendings without an owner call — that changes approval semantics, not just storage. |
| G-2 | (b) Owner start/stop/status through the shipped doors | **PARTIAL** | *Status* of the daemon itself: EXISTS everywhere `vaultd.mjs status` runs (and is the installers' health proof on Linux). *Service* start/stop/status: macOS/Linux owners get native doors (`launchctl`, `systemctl`) but the armor tree only **documents removal**, not a start/stop/status trio; there is no unified shipped door. **Windows: ABSENT** — no shipped start/stop/status for the task at all (install registers+starts; README documents unregister only). Draft closing the Windows hole: `drafts/DRAFT-windows-vaultd-service-control.ps1`. Note also: the Kingmaker door (`kingmaker …`) has **no vaultd service verb at all** — the shipped doors for vaultd are the armor installers + platform service managers, and the plan's wording ("installed by the unit installer, owner-controllable … through the shipped doors") is satisfied, if at all, on the armor side, not the engine side. Coordinator should confirm that's the intended reading. |
| G-3 | (b/c) Exit-78 respect outside systemd | **PARTIAL — parity asymmetry, NEW FINDING** | `RestartPreventExitStatus=78` exists only in systemd. macOS plist: `KeepAlive=true` **unconditional**, `ThrottleInterval=10` — launchd has no exit-code filter, so a config-refused vaultd is relaunched every ≥10 s indefinitely (log spam + a permanently failing daemon presented as "kept alive"). Windows: same class of problem via 999× restarts (G-1b). No honest unit-file fix exists for launchd; the options (wrapper that maps 78 → park, or accepting + documenting the asymmetry) are a coordinator/owner call — this lane drafts neither silently. |
| G-4 | (c) `kingmaker stop` reaps only its own | **EXISTS (engine mechanism, 4.3-proven pattern) / PARTIAL (as 0.2 acceptance)** | `cmdStop` (`cli.mjs` ~2791) stops only (i) the pid-recorded, command-line-proven managed Ollama and (ii) the resident engine whose pid is verified to run **this install's** entry files (Linux `/proc` cmdline, `ps`, and a win32 CIM branch all present) — with wait-for-exit + bounded SIGKILL escalation. It contains **no reference to vaultd or the armor service**: an always-on vaultd installed by the armor installer survives `kingmaker stop`. That is arguably the correct 0.2 end-state (the service is supervisor-owned, not launcher-owned), but it is a **doctrine point the coordinator must state explicitly**: after 0.2, "Kingmaker is stopped" ≠ "vaultd is stopped," and the 4.3 stop proof re-run the plan requires must assert vaultd's state deliberately (still-up-if-service-installed; reaped-if-launch.mjs-foreground, whose SIGTERM forwarding to its vaultd child does exist in `launch.mjs`). The re-run itself has not happened in the 4.4 layout. |
| G-5 | (d) Engine background-enable Linux/Windows equivalents | **ABSENT** | §2/V-7: `background.mjs` is macOS-only with no platform branch; no Linux/Windows equivalent exists in the engine tree. Drafts toward closing: `drafts/DRAFT-engine-background-linux-user.service` (systemd **user** unit — session posture matching Login Item semantics; deliberately no linger) and `drafts/DRAFT-engine-background-windows-task.ps1` (AtLogOn task sketch). Both need an engine-side platform branch in `runBackgroundCommand()` — engine work, outside this lane's tree, listed in §6. |

---

## 5. Windows transport — summary (full note: `WINDOWS-TRANSPORT-DESIGN.md`)

Design only; no implementation claimed. Options weighed: **(A) named
pipes** for both channels — recommended end-state if AF_UNIX fails its
drill: keeps the NDJSON protocol and two-channel split, only address
derivation becomes platform-aware; central risk is that Node exposes
no pipe-ACL control, so the owner token file becomes the real
owner-channel gate and requester-pipe reachability must be measured,
not assumed (which makes Phase 2.2's owner-gating a prerequisite).
**(B) localhost TCP + tokens** — rejected as default: exposes both
channels to every local process (and browser-adjacent probing) and
forces a new credential onto the requester channel. **(C) rely on
Node/Windows AF_UNIX** — test **first** on the live host (smallest
delta if it passes the full start→status→kill→restart→owner-act
drill), never declare proven without that drill. **(D) native service
host binary** — rejected for 0.2 (none ships in the ecosystem; adding
one is a vetting decision above this lane). Cross-cutting: the POSIX
mode-bit privacy gate (G-1b) must gain an ACL-based Windows form with
exit-78 semantics preserved, before any option can be called done.

---

## 6. Ordered work list to close 0.2

1. **Fold the service trees into the shipping layout** (coordinator /
   Lane A merge step): bring `linux/`, `mac/`, `windows/` from
   `scripture-armor-v2/` into the merged `scripture-armor/` and confirm
   the unit installers (Kingmaker's) carry them. Without this, every
   item below proves the wrong tree. *(V-10)*
2. **Coordinator ruling on G-1e wording** (pending-queue acceptance →
   the re-presentable/no-claim-consumed formulation) and on **G-4's
   doctrine point** (service-installed vaultd survives `kingmaker
   stop`, stated in the acceptance re-run). Both are wording/doctrine,
   not code — but 0.2 can't be tested until they're settled.
3. **Linux live install drill** on a disposable host/VM (not the shared
   gauntlet box): fresh install → status (health gate) → `systemctl
   kill` → daemon back → reboot → daemon back; seal fingerprint +
   registry before/after diffed; exit-78 drill (serve against an empty
   identity dir under the unit → no restart loop). Closes G-1a/G-1c/
   G-1d for Linux.
4. **macOS scripted-install reboot proof** on the next real Mac
   install (the standing open item from DEFAULT-DAEMON-REPORT):
   install via `mac/install-armor.sh` → reboot → daemon answers before
   login; same fingerprint/registry checks. Plus a coordinator call on
   the **G-3 KeepAlive/exit-78 asymmetry** (document-as-known or build
   the wrapper) — and add a post-install status verification to
   `mac/install-daemon.sh` for parity with Linux's `verify_started()`.
5. **Windows first live run** (plan 9.3 sitting): in order — (i) does
   `serve()` start at all (G-1b gate); (ii) AF_UNIX drill per the
   design note; (iii) task registration + reboot + kill/restart with
   fingerprint/registry checks. If (i)/(ii) fail, implement **named
   pipes (Option A)** + ACL-form privacy gate in the armor tree, then
   re-drill. Adopt `drafts/DRAFT-windows-vaultd-service-control.ps1`
   (after a live PowerShell parse + run) as the shipped Windows door.
   *(G-1a″, G-1b, G-2-Windows)*
6. **Engine background equivalents** (engine lane, not armor): add
   platform branches to `lib/background.mjs`'s `runBackgroundCommand`
   — Linux via the draft user unit, Windows via the draft logon task —
   keeping the existing status vocabulary and the enable→also-launch /
   disable→also-stop semantics of `cmdBackground`. *(G-5)*
7. **Stop-proof re-run in the assembled 4.4 layout** (plan's own
   acceptance, after 1–6): `kingmaker stop` reaps engine + managed
   Ollama and nothing else; vaultd state asserted per the G-4 ruling;
   results written into the phase verification file, failures included.
8. **Production parity (owner-gated, not this lane):** the Linux
   installer set and any Windows fixes currently exist only in the
   local public-line tree — `linux/` was explicitly excluded from the
   2026-10-26 production push. A separate Robbie-gated push is needed
   before "shipped" can be said of them in the public repo sense.

---

## 7. OD encounters

- **OD-4 (mesh vault host pick): NOT ENCOUNTERED in the 0.2 files —
  flagged for adjacency only.** Nothing in any installer picks a host,
  copies an identity off-machine, or sets `estate.mesh_listen`; the
  mesh listener is vaultd policy config, untouched by the service
  layer. The installers' `--designated-host` flag (sleep/power policy
  so a host *can* stay up) is adjacent vocabulary but is **not** the
  OD-4 decision and was not treated as one; which machine is
  designated remains per-install owner choice, and OD-4 still gates
  Phase 10 addressing only. **Not defaulted.**
- **OD-5 (Apple Developer enrollment): NOT ENCOUNTERED — flagged for
  adjacency only.** The macOS daemon installs an unsigned Node script
  via launchd; no code signing, notarization, Endpoint Security
  entitlement, or Developer Program material appears anywhere in
  `mac/` (grep-verified). The LaunchDaemon path neither needs nor
  advances OD-5; it still gates Phase 9.4 only, on Robbie's schedule.
  **Not defaulted.**
- No other OD was touched by anything this lane read or drafted.

## 8. Lane deliverables

- `SERVICE-REPORT.md` (this file)
- `WINDOWS-TRANSPORT-DESIGN.md` — full transport design note (§5 summary)
- `drafts/DRAFT-windows-vaultd-service-control.ps1` — missing Windows
  start/stop/status door (G-2)
- `drafts/DRAFT-engine-background-linux-user.service` — engine
  background-enable Linux equivalent draft (G-5)
- `drafts/DRAFT-engine-background-windows-task.ps1` — engine
  background-enable Windows equivalent draft (G-5)

All drafts are marked DRAFT in-file, were not executed, and install
nothing. No source tree was modified; no service was installed,
enabled, or started on this machine at any point in this lane.
