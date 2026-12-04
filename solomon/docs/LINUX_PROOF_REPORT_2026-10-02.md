# Linux headless server — proof report (2026-10-02)

Branch `feat/linux-headless-server`, based on `125b6bdae`: the commit `/Applications/Solomon.app` was built from (its `solomon-build.json` `sourceRef`). This records what was proven before any EVO-X2 exists, where it was proven, and what only the hardware can prove. Nothing here is projected; each line names the command that produced it.

## Where it ran

| Layer | What |
|---|---|
| Host | MacBook (Apple M3, 8 GB, macOS 26.6.2), shared with other sessions: load average 16–33 during the run |
| VM | podman 6.1.2 machine `solomon-linux`: Fedora CoreOS, kernel 7.1.10 aarch64, 8 vCPU, 4 GiB RAM, Rosetta enabled |
| Build container | Ubuntu 24.04.5 LTS **x86_64** (Rosetta-translated), Node 24.21.0, gcc 13.3, cmake 3.28.3, shaderc 2023.8 (glslc), Python 3.12.3 |
| Service container | Ubuntu 24.04.5 x86_64 with **systemd as PID 1** (`podman run --systemd=always`), the `.deb` installed with `apt` |

**What a container cannot prove.** A container restart re-runs systemd's boot inside the container, but it is not a kernel or firmware boot. The VM has no AMD GPU, so no amdgpu, RADV, KFD or ROCm code ran. All x86-64 code ran under Rosetta, which exposes AVX2 but not AVX-512. Section "Hardware-only" lists these items.

## 1. The Linux package builds (proven in the VM)

| What | Command | Result |
|---|---|---|
| Speech runtime | `node scripts/solomon-build-voice-runtime-linux.mjs --fetch` (CPU-only rerun: `SOLOMON_WHISPER_VULKAN=0 SOLOMON_WHISPER_CPU_VARIANTS=0`) | whisper.cpp **v1.9.4 @ 927cfce3** built; `ggml-base.bin` sha1-verified against the v1.9.4 table; Silero VAD magic checked. The staged copy (its own `$ORIGIN` libs, `LD_LIBRARY_PATH` cleared) transcribed `samples/jfk.wav`: *"And so my fellow Americans, ask not what your country can do for you, ask what you can do for your country."* (8.6–10.7 s on emulated x86-64). `libgomp.so.1` is bundled (see §3). |
| Full package | `npm run package:linux` | **exit 0 in 19 m 43 s**. The clean compile (server `tsc`, app `vite`, `build:desktop`) passed on Linux, so this branch type-checks. `Solomon-1.0.0.AppImage` 463 MiB and `solomon-desktop_1.0.0_amd64.deb` 382 MiB. |
| Disclosure | `desktop/dist/LINUX_BUILD_DISCLOSURE.txt` | included: `voice-runtime`, `playwright-browsers` (Playwright 1.61.1 headless shell). Omitted: `guardrails-runtime`, `agent-runtime` (+ knowledge), both macOS builds, with reasons |
| Final artifact | after the three fixes in §3 | `solomon-desktop_1.0.0_amd64.deb` sha256 `22117ee0444097cd5a1279052ccf478e0aae13e59defeadee4d4b662f4695e4d`. A copy is in the worktree's git-ignored `desktop/dist/` |

**Vulkan was not finished in the VM.** The Vulkan + all-CPU-levels whisper build was started. The shader toolchain ran (`glslc` generated SPIR-V from the 145 pinned `.comp` shaders). But compiling ran at about 2 objects/min under emulation on a shared host (123 of 397 after ~70 min), so it was stopped. The shipped `.deb` therefore has the x86-64-v3 (AVX2) CPU backend only. The Vulkan build is step 0 of the arrival checklist: native on the box, minutes.

## 2. It runs as a 24/7 systemd service (proven in the service container)

Steps run, in a fresh container:

1. `apt install ./solomon-desktop_1.0.0_amd64.deb` (Installed-Size 1,076,941 KB; `/usr/bin/solomon` alternative registered).
2. `sudo /opt/Solomon/resources/linux/install-server.sh --profile strix-halo-64gb --owner-email owner@solomon.local`.
3. `proof-server.sh --wav jfk.wav`.
4. A container restart, then `proof-server.sh` again.

| Check | Result |
|---|---|
| install-server.sh | Created system user `solomon`; wrote `/etc/solomon/solomon.env` (profile strix-halo-64gb); enabled the unit; **"solomon.service is active (health answered)"** |
| `systemd-analyze verify solomon.service` | Clean: exit 0, no output |
| Unit enabled (start at boot) / active / `Restart=always` / runs as `solomon` | PASS / PASS / PASS / PASS |
| `GET /api/health` on 127.0.0.1:3001 | PASS: `{"ok":true,"data":{"mode":"LOCAL","runtimeSurface":"merchant","runtimeEdition":"PAID_CORE",…},"validator":"liveness"}` |
| Restart after `systemctl kill -s KILL solomon` | **PASS: healthy and `active` again in 26 s** (PID 158 → 266) |
| Boot (container restart, nothing run by hand) | **PASS: healthy 50 s after start**, all checks pass |
| Logs in journald | PASS: `journalctl -u solomon` shows the launcher's events, the backend boot banner and `GET /api/health` lines |
| Launcher from inside `app.asar` | PASS: Electron-as-Node ran `desktop/headless-server.mjs` and its ES-module imports from the archive |
| Packaged whisper on a clean system, as `solomon` | PASS: correct JFK transcript (50.8 s, 8 threads on ~2 real cores) |
| Transcription **through** `POST /api/voice-sidecar/transcribe-audio` | **NOT PROVEN.** The route allows 15 s and emulated whisper takes ~50 s, so the server answers "no local STT lane" (the lane times out). A speed limit of the emulator, not a defect: on native Zen 5 the same base-model transcription is a fraction of a second. Checklist step 8 runs it on the box. |

**Container-only accommodations (not in the package, labelled in the proof script).** Rosetta-translated x86-64 systemd on an arm64 kernel can't do two things:

- Install seccomp filters for a non-root service. `ProtectKernelModules`, `ProtectKernelTunables`, `RestrictSUIDSGID`, `LockPersonality`, `SystemCallFilter`, `SystemCallArchitectures` and `RestrictNamespaces` each fail with `217/USER` for `User=solomon` but work as root (bisected with `systemd-run`).
- Run `MemoryDenyWriteExecute`. Rosetta: "unable to mmap ExecutableHeap"; this is why the container's own journald crashed with SIGTRAP.

So the proof container adds `solomon.service.d/rosetta-container.conf`, which switches off the four hardening options, and `systemd-journald.service.d/rosetta-container.conf` with `MemoryDenyWriteExecute=no`. **The shipped unit keeps all its hardening.** Those options are standard in Ubuntu's own units on real x86-64 kernels, and EVO-X2 checklist steps 7–8 exercise them unmodified.

## 3. Bugs the proof found, fixed in this branch

| Found by | Bug | Fix |
|---|---|---|
| systemd: `status=216/GROUP` | `SupplementaryGroups=render video` fails the whole unit on a host with no `render` group | Dropped. `install-server.sh` adds `solomon` to the groups that exist, and systemd applies the account's groups |
| journal: `EACCES mkdir /opt/Solomon/resources/solomon-runtime/data/artifact-store` | With the worker on, it kept its artifact store **inside the runtime bundle**. That is read-only under `/opt`, and on macOS/Windows it is inside the signed `.app` / install dir (latent there: the worker is off by default on the Mac) | `SOLOMON_WORKER_ARTIFACT_STORE_ROOT` → the worker's state root, in both the headless launcher and `desktop/main.mjs` |
| clean system: `libgomp.so.1: cannot open shared object file` | The build container had GCC's OpenMP runtime; a fresh Ubuntu does not | The builder bundles every non-base-system library the speech binaries load (`$ORIGIN`) and fails if any still resolves to the build host; `tests/linux-headless-server` PKG-08 checks the built package |

## 4. Proof suites

| Suite | macOS (this Mac) | Linux x64 (build container) |
|---|---|---|
| `tests/linux-headless-server` (new) | 44/44, 2 skipped (the systemd and built-package checks are Linux-only) | **48/48** incl. `systemd-analyze verify` and PKG-06..08 on the built package |
| `test:packaged-module-closure` (now Linux-layout aware) | not run (no fresh Mac package) | **8/8** against `linux-unpacked/resources/app.asar`; Mac voice checks skipped |
| `test:gpu-render-tier` (+8 AMD/Strix Halo cases) | 30/30 | 30/30 |
| `tests/model-memory` | 7/7 (caught and fixed a rounding regression on the 8 GB Mac) | 7/7 |
| `test:vgpu-shader-tier` | 12/12 | 12/12 |
| `test:installer-nodes` / `test:installer-programs` | 80 / 81 | 80 / 48 static (the install proof needs macOS `ditto`/`hdiutil`: honest skip) |
| `test:voice-tts-fallback`, `test:voice-engine-tier` | — | pass |
| `test:local-voice-sidecar`, `test:godot-city-flythrough` | — | honest skips (no STT lane in the build tree; no Godot) |
| `production-cancel-godot-lane`, `test:titan-animation` | — | pass |
| `test:solomon-runtime-loop` | — | PASS (21 events, grounded voice objective → verified result) |

## 5. Hardware-only: what the EVO-X2 must prove

These cannot be proven without the box. Each one is a step in [EVO_X2_ARRIVAL_CHECKLIST.md](EVO_X2_ARRIVAL_CHECKLIST.md).

1. A real kernel boot. Also the shipped unit's seccomp/hardening options, unmodified (steps 7–9).
2. amdgpu, RADV, KFD and GTT on the Radeon 8060S (gfx1151). The KFD-topology APU detection (`gpu-render-tier.ts`) is tested only against fixtures (steps 3, 4, 12).
3. Ollama using the iGPU through Vulkan (`OLLAMA_VULKAN=1`, `OLLAMA_IGPU_ENABLE=1`, both confirmed in Ollama's `envconfig`), and its tokens/s on a 30B MoE (step 11).
4. The whisper.cpp **Vulkan** module, built and run on RADV (step 0 build, step 14 run). Also the AVX-512 CPU backend on Zen 5.
5. Transcription through the service API within its 15 s budget (step 8). Kokoro TTS via `setup-voice.sh` (CPU torch; step 14).
6. Tailscale unattended, `serve` on the tailnet, and pairing a phone (steps 5, 15, 16).
7. The principal-enforcement decision (`SOLOMON_CS_ENFORCE`; step 17).

