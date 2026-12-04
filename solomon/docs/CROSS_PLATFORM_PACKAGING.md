# Cross-Platform Desktop Packaging — Status Matrix

Solomon ships as a native Electron desktop application. This document is the truthful,
per-platform status of what **builds in a given environment** versus what **must be
staged on a real host of that OS**. It is written to the repo's no-fake doctrine: every
"builds" claim below was produced by an actual build in the stated environment; every
"needs a real host" is disclosed, not stubbed.

Last verified: 2026-08-28, in a Linux x64 container (Node 22, electron-builder 26.15.3,
electron 41.10.5), on branch `cloud/crossplatform-packaging-20260828`. The toolchain has since
moved: Node **22.13 or newer** is required (24 LTS recommended; `engines` + `.nvmrc` = 24, and every CI
workflow uses 24; the launch-test workflow also runs 22.13.0), and the lock resolves electron 41.10.7. The build numbers below are from that
2026-08-28 run.

## Summary matrix

| Platform | Target(s) | Builds in-env here (Linux x64) | Needs a native host | Native runtimes (voice/agent/knowledge) |
| --- | --- | --- | --- | --- |
| **Linux** | AppImage, deb (+ headless systemd service) | ✅ **Built + boot-tested**; 2026-10-02 rebased onto the live build and run under systemd ([proof](LINUX_PROOF_REPORT_2026-10-02.md)) | — | whisper.cpp STT (Vulkan + CPU backends) staged by `scripts/solomon-build-voice-runtime-linux.mjs`; Kokoro reply voice via `setup-voice.sh`; wake/guardrails/Goose/knowledge are macOS builds (disclosed in `LINUX_BUILD_DISCLOSURE.txt`) |
| **macOS** | dir, dmg, zip | ❌ (needs macOS/arm64) | ✅ macOS Apple-silicon host | Staged by `solomon:bootstrap-northstar-tools` + voice/guardrails scripts on the Mac |
| **Windows** | nsis, dir (x64) | ❌ (needs Windows) | ✅ Windows runner | whisper.cpp.exe / CPython-win / Goose-win / sharp-win staged on Windows |

The **core Solomon runtime** (`desktop/build/runtime` — the bundled server + operator app +
DuckDB/LanceDB/sharp/Playwright native closure + Godot project + governance trust anchors)
is produced natively by `npm run build:desktop` on **each** OS and is now genuinely
cross-platform (see "Build-script portability fix" below). The **OS-specific native
runtimes** (voice, agent/Goose, knowledge) are `existsSync`-guarded in the packaging
overrides, so the app packages and boots **degraded** without them (per the
cold-start-recovery design) and ships **runtime-complete** only on a host that has staged
them.

## Linux

**2026-10-02: rebased onto the completed (live Mac) build.** `npm run package:linux` is now
`scripts/solomon-package-linux.mjs`, which runs in the same order as `package:mac`:

1. A clean compile (`package:prep`).
2. The optional native runtimes, each omission disclosed in `desktop/dist/LINUX_BUILD_DISCLOSURE.txt`.
3. The foundation capability manifest.
4. electron-builder: `linux-unpacked`, AppImage and deb.

The package also carries a headless server mode (`resources/linux`): the `solomon-server` launcher,
systemd units, `install-server.sh` and `setup-voice.sh`. Setup and the 24/7 service are in
[LINUX_HEADLESS_SERVER.md](LINUX_HEADLESS_SERVER.md). What was proven, and where, is in
[LINUX_PROOF_REPORT_2026-10-02.md](LINUX_PROOF_REPORT_2026-10-02.md). The rest of this section
records the 2026-08-28 round.

**Command (native Linux host):**

```bash
npm ci && npm --prefix server ci && npm --prefix app ci
node scripts/solomon-build-voice-runtime-linux.mjs --fetch   # pinned whisper.cpp + models → desktop/build/voice-runtime
npm run package:linux                                        # = scripts/solomon-package-linux.mjs (--dry-run prints the plan)
```

**Installing on a Linux desktop:** the AppImage needs FUSE 2. On Ubuntu 22.04+ it is not installed
by default: `sudo apt install libfuse2` (Ubuntu 24.04: `libfuse2t64`). You can also run it without
FUSE: `./Solomon-*.AppImage --appimage-extract-and-run`. On Debian/Ubuntu, prefer the `.deb`
(`sudo apt install ./desktop/dist/solomon-desktop_*_amd64.deb`), which needs no FUSE.

**Produced artifacts** (this environment, 2026-08-28):

| Artifact | Path | Size |
| --- | --- | --- |
| AppImage | `desktop/dist/Solomon-1.0.0.AppImage` | 582 MiB (610,025,430 bytes) |
| deb | `desktop/dist/solomon-desktop_1.0.0_amd64.deb` | 382 MiB (400,084,532 bytes) |

**Boot test — PASSED** (headless, this container):

The container lacks `libfuse2`, so the AppImage cannot self-mount. It was validated by
extracting it (`--appimage-extract`) and launching the inner `solomon` binary under
`xvfb-run` with `--no-sandbox` (root-in-container). Result:

- `[startup] {"event":"electron_ready","port":3001}`
- `[startup] {"event":"backend_spawned","port":3001}`
- `[backend] Solomon runtime listening on 127.0.0.1:3001`
- `GET http://127.0.0.1:3001/api/health` → **HTTP 200**
  `{"ok":true,"data":{"mode":"LOCAL","runtimeSurface":"merchant","runtimeEdition":"PAID_CORE",...},"validator":"liveness"}`
- `[startup] {"event":"voice_module_boundary_complete"}` — voice module handled the
  **absent** voice-runtime cleanly (degraded boot, as designed).

This proves the packaged Electron shell boots on Linux, the bundled backend starts, the
**Linux** DuckDB/LanceDB native bindings load, and the runtime reaches a healthy liveness
state. (dbus/camera-permission errors in the log are container-environment noise, not
runtime failures.)

Full desktop-environment validation (window/tray, tasklist WM_CLASS association, install
via deb/AppImage on a real Linux desktop) is left for a hand-validated Linux desktop, per
the repo's host-bound no-CI doctrine.

**Native runtimes on Linux. In the 2026-08-28 round they were NOT staged (disclosed). Superseded on 2026-10-02:** the whisper.cpp STT runtime is now built and staged on Linux (see above). The wake spotter, Kokoro onnx bundle, guardrails, Goose and knowledge runtimes are still macOS builds, and the package lists them as omitted.

The voice runtime (wake + Silero VAD + whisper.cpp STT + Kokoro TTS), the agent/Goose
runtime, and the knowledge runtime are OS-specific and require model weights / binaries
that need network egress this sandbox blocks. They were **not faked**. Their
`extraResources` entries are `existsSync`-guarded, so the AppImage/deb package and boot
**without** them. To ship a runtime-complete Linux build, stage them on a **networked
Linux host** (build the Linux whisper.cpp binary via `scripts/solomon-build-voice-runtime.mjs`,
etc.) before `npm run package:linux`.

## Windows (config current; binary NOT built here)

There is no Windows toolchain, wine, or Windows runner in this Linux container, so **no
`.exe` was produced**. This round validated and brought the config/workflow current only.

**Command (real Windows runner):**

```powershell
npm ci; npm --prefix server ci; npm --prefix app ci
npm run build:server; npm run build:app; npm run build:desktop
npm run package:win
# = npm run package:prep && node desktop/run-electron-builder.mjs --win nsis dir --x64
```

**NSIS installer config** (`package.json` → `build.nsis`) — reviewed, complete and current:
per-user install (`perMachine:false`, `oneClick:false`), installer/uninstaller/header icons
(`assets/solomon.ico`), desktop + Start-menu shortcuts, `menuCategory`, `shortcutName`,
`artifactName: Solomon-Setup-${version}.${ext}`, `allowToChangeInstallationDirectory:true`,
`differentialPackage:false`. No changes were required; no signing certs were invented
(release signing stays gated behind `SOLOMON_RELEASE_SIGNING=required` + CSC secrets).

**win-arm64:** left at **x64 only**. electron supports win-arm64, but the win-arm64
DuckDB/LanceDB/sharp native bindings could not be verified/tested from this Linux
container, so adding it would be speculative. Documented here as a low-risk future
addition to enable once validated on a Windows-on-ARM host.

**Workflow** (`.github/workflows/solomon-windows-release-update.yml`) — current: `windows-latest`,
Node 24, checkout, `npm ci` at root + server + app, `build:server`/`build:app`/`build:desktop`,
`package:win`, signed-release verification, release-validation proofs, and upload. This round
fixed the backup-artifact upload path to a version glob (`Solomon-Setup-*.exe`) so it no longer
hardcodes `1.0.0`. Repo CI infra is known-red at setup; this config is not asserted to pass here.

**Must be built/staged on a Windows machine (out of scope for a Linux container):** the real
`Solomon-Setup-*.exe` (signed) and the win-native runtimes — `whisper.cpp.exe`, CPython-win,
Goose-win, sharp-win. This is the honest boundary; none of it was stubbed.

## Build-script portability fix (enables Linux **and** Windows)

`desktop/build-desktop-assets.mjs` previously **hardcoded** `@duckdb/node-bindings-darwin-arm64`
and `@lancedb/lancedb-darwin-arm64` as **required** copies. npm installs only the native
binding matching the build host's os/cpu/libc, so on Linux (and on a Windows runner) this
step hard-failed with `@duckdb/node-bindings-darwin-arm64 not found` — which is why Linux
was `target: none` and the Windows `build:desktop` step could not complete either.

The fix (`resolveInstalledNativeBinding`) discovers whichever DuckDB/LanceDB platform binding
is actually installed — exactly like the pre-existing dynamic `@img/sharp-*` selection — and
prefers the glibc/gnu variant over `-musl`. This makes `build:desktop` genuinely
cross-platform:

- macOS/arm64 → `@duckdb/node-bindings-darwin-arm64`, `@lancedb/lancedb-darwin-arm64`
- Linux/x64 → `@duckdb/node-bindings-linux-x64`, `@lancedb/lancedb-linux-x64-gnu`
- Windows/x64 → `@duckdb/node-bindings-win32-x64`, `@lancedb/lancedb-win32-x64-msvc`

`desktop/run-electron-builder.mjs` gained a `--linux` branch in its target resolution and a
per-platform unpacked-directory resolver (`mac-arm64` / `linux-unpacked` / `win-unpacked`) so
the running-app guard and the runtime-update-manifest stage point at the correct location on
every OS.

## Validation status (this environment)

| Check | Command | Result |
| --- | --- | --- |
| Agentic graph-loop proof | `npm run test:solomon-runtime-loop` | PASS (before and after) |
| Packaged module closure (files allow-list) | `npm run test:packaged-module-closure` | PASS 5/5 (voice PMC-09..14 skipped — voice-runtime absent) |
| Linux package build | `npm run package:linux` | PASS (AppImage + deb) |
| Linux boot + backend health | extract + `xvfb-run ./solomon` + `/api/health` | PASS (HTTP 200 liveness) |
| `release:validate` | `npm run release:validate` | Not runnable on Linux — hardcoded to `win-unpacked` + `Solomon-Setup-*.exe`; Windows-only validator |
| `run-platform-package-test.mjs` | `npm run package:test` | At the time: rejected Linux. **Now** it packages the **host OS** (macOS: `dir` + optional runtimes; Windows: `package:win`; Linux: `--linux dir`) and runs the packaged smoke against it; any other host exits `PACKAGE_TEST_UNSUPPORTED_HOST` |

`release:validate` is still a Windows-only validator. At the time of this run, Linux boot validation
was done with the extract + xvfb + health-probe method above.
