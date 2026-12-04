# Solomon as a headless Linux server

How to run Solomon 24/7 on a Linux box with no screen: one service, restarted when it fails, started at boot, and reached from your other devices over Tailscale. The target is the GMKtec EVO-X2 (AMD Ryzen AI Max+ 395 "Strix Halo", Radeon 8060S iGPU, 64 GB unified memory). The steps work on any x86-64 Ubuntu 24.04 machine.

What has been proven so far is in [LINUX_PROOF_REPORT_2026-10-02.md](LINUX_PROOF_REPORT_2026-10-02.md). The one-page checklist for when the hardware arrives is [EVO_X2_ARRIVAL_CHECKLIST.md](EVO_X2_ARRIVAL_CHECKLIST.md).

## What runs

The `.deb` installs the same Solomon the Mac app runs: the bundled server, the operator console, and the Electron shell, under `/opt/Solomon`. Headless mode does not open the shell's window. `resources/linux/solomon-server` runs the packaged binary as Node (`ELECTRON_RUN_AS_NODE=1`) on `desktop/headless-server.mjs`. That launcher does the part of `desktop/main.mjs` that needs no window:

- It creates the runtime home: `.env` (0600, the same keys the desktop writes, never overwritten), `data/` and `keys/`.
- It gives the bundled server the same environment the desktop shell gives it.
- It starts the server, and the worker node if `SOLOMON_ENABLE_LOCAL_WORKER=1`.
- It forwards `SIGTERM`, and exits non-zero when a child dies so systemd restarts it.

A missing bundle or an unstorable setting exits 78, which the unit treats as "do not restart" (`RestartPreventExitStatus=78`).

| Piece | File (in the package: `/opt/Solomon/resources/linux/`) |
|---|---|
| Launcher wrapper | `solomon-server` (`--print-plan` shows the resolved layout and env, with no secrets; `--wait-healthy N` polls `/api/health`) |
| System unit | `solomon.service`: user `solomon`, state in `/var/lib/solomon`, `Restart=always`, starts at boot, and counts as "active" only after `/api/health` answers ok |
| User unit | `solomon-user.service`, for a Linux desktop that also uses the window app (same profile as the app; quit the app first) |
| Settings | `/etc/solomon/solomon.env`, from `solomon.env.example` or `profiles/strix-halo-64gb.env` |
| Ollama settings | `ollama-solomon.conf`, installed as `/etc/systemd/system/ollama.service.d/solomon.conf` |
| Installer | `install-server.sh` |
| Reply voice | `setup-voice.sh`, `voice/kokoro_tts.py`, `voice/venv-kokoro.txt` |
| Proof | `proof-server.sh [--wav speech.wav]`: enabled + active + `Restart=always`, health, loopback-only port, restart after `SIGKILL`, transcription through the service, GPU/Ollama/Tailscale facts |

Logs go to journald: `journalctl -u solomon -f`.

## Build the package (on Linux)

The package carries the build host's native addons (DuckDB, LanceDB, sharp), so it is built on Linux x64: a Linux machine, VM or container. On this Mac, a podman VM running an x86-64 Ubuntu 24.04 container works; see the proof report for the exact commands.

```bash
npm ci && npm --prefix server ci && npm --prefix app ci
node scripts/solomon-build-voice-runtime-linux.mjs --fetch
npm run package:linux
```

The second command clones the pinned whisper.cpp v1.9.4, fetches the pinned STT and VAD models, builds and stages the speech runtime, and transcribes a sample to prove it. `npm run package:linux` runs `scripts/solomon-package-linux.mjs`, in the same order as `package:mac`:

1. A clean compile (`build:all`).
2. The optional runtimes: whisper.cpp voice, and the Playwright browser if one is installed.
3. The foundation capability manifest.
4. electron-builder (`linux-unpacked`, AppImage, deb).
5. `desktop/dist/LINUX_BUILD_DISCLOSURE.txt`, which lists every optional runtime it left out and why.

`--dry-run` prints the plan. `SOLOMON_LINUX_TARGET=dir` builds only the unpacked app.

## Install on the server

```bash
sudo apt install ./solomon-desktop_1.0.0_amd64.deb
sudo /opt/Solomon/resources/linux/install-server.sh \
     --profile strix-halo-64gb --ollama-dropin --owner-email you@example.com
systemctl status solomon
curl -s http://127.0.0.1:3001/api/health
```

`install-server.sh` does four things:

1. Creates the `solomon` system user, in the `render` and `video` groups (GPU device nodes).
2. Writes `/etc/solomon/solomon.env` from the profile, only if that file does not exist yet.
3. Installs the unit and the Ollama drop-in.
4. Enables the service and starts it, then waits for health.

It never touches existing settings or `/var/lib/solomon`. To update, install the new `.deb` and run `sudo systemctl restart solomon`.

**From a source checkout instead of the `.deb`:** run `npm run build:all`, then `node desktop/headless-server.mjs`. It serves `desktop/build/runtime`. For a unit, override `ExecStart=` with that command (`systemctl edit solomon`), using the absolute path of a Node 22.13+ binary.

## Ollama on the Strix Halo iGPU

Install Ollama with its Linux installer (`curl -fsSL https://ollama.com/install.sh | sh`). It creates `ollama.service`. `install-server.sh --ollama-dropin` adds `/etc/systemd/system/ollama.service.d/solomon.conf`, which sets:

- loopback only;
- `OLLAMA_VULKAN=1`;
- `OLLAMA_IGPU_ENABLE=1`;
- four resident models and two parallel requests;
- 30-minute keep-alive;
- flash attention.

Apply it with `sudo systemctl daemon-reload && sudo systemctl restart ollama`.

- **Vulkan (Mesa RADV) is the default path.** Ollama gained Vulkan in 0.12.11 behind `OLLAMA_VULKAN=1`. Community Strix Halo guides report Vulkan generation speed at or above ROCm, and say a recent Ollama drops the iGPU unless `OLLAMA_IGPU_ENABLE=1` is set. Install `mesa-vulkan-drivers` (RADV), and remove AMDVLK if present.
- **ROCm** works on gfx1151 per the same community reports: ROCm 7.2 in practice. Reports also say ROCm 10 lists gfx1151 officially; this was not checked against AMD's support matrix. Use it with `HSA_OVERRIDE_GFX_VERSION=11.5.1`, and for compute `amdgpu.cwsr_enable=0` (ROCm#5590). It is the second choice here, because Vulkan needs no ROCm install.
- **Memory.** Set the BIOS UMA frame buffer to its minimum (512 MB) and let the GPU use system RAM through GTT, so Linux still sees about 63 GB. The community 128 GB recipe is `amdgpu.gttsize=131072 ttm.pages_limit=31457280`. Scaled to 64 GB, leaving about 8 GB to the OS, that becomes `amdgpu.gttsize=57344 ttm.pages_limit=14680064`. Verify on the box with `cat /sys/class/drm/card*/device/mem_info_gtt_total`.
- **What Solomon sees.** `gpu-render-tier.ts` now reads amdgpu sysfs and the KFD topology. The Radeon 8060S reports as `AMD Radeon gfx1151 (integrated)`, unified, and model memory is RAM plus the BIOS carve-out. Blender GPU tiers stay HELD until the ROCm HIP runtime is installed, because Cycles needs HIP, not Vulkan.

### Models

What Solomon pulls for 64 GB (`scripts/lib/solomon-ram-tiers.mjs`, 48 GB+ tier):

- the base set: `qwen3:0.6b`, `qwen3:1.7b`, `qwen2.5-coder:1.5b`;
- `llama3.2:3b`, `qwen3:8b`, `qwen2.5-coder:7b`, `qwen3:14b`;
- `nomic-embed-text`, the legacy embedder default.

The larger local model this box has room for is a 30B MoE: `qwen3:30b-a3b`, about 19 GB at Q4.

```bash
for m in qwen3:0.6b qwen3:1.7b qwen2.5-coder:1.5b llama3.2:3b qwen3:8b qwen2.5-coder:7b qwen3:14b nomic-embed-text qwen3:30b-a3b; do ollama pull "$m"; done
```

`qwen2.5-coder:3b` stays out: its license is non-commercial and the orchestrator denies it.

### The 8 GB limits are settings, not code

The Mac's "one heavy model at a time" behavior comes from env knobs. The 64 GB profile raises them:

| Setting | 8 GB default | `strix-halo-64gb` | Where it is read |
|---|---|---|---|
| `OLLAMA_MAX_LOADED_MODELS` / `OLLAMA_NUM_PARALLEL` | 1 / 1 | 4 / 2 (same values in the Ollama drop-in) | `ollama-residency-cap.ts`, Ollama |
| `SOLOMON_HEAVY_MODEL_MB` | 1500 | 16000 (one 30B MoE at a time; 8–14B models load alongside) | `ollama-model-load-guard.ts` |
| `SOLOMON_MODEL_LOAD_MAX_FRACTION` | 0.4 | 0.5 | `ollama-model-load-guard.ts` |
| `SOLOMON_LOCAL_CODING_MODEL` | `qwen2.5-coder:1.5b` | `qwen2.5-coder:7b` (Apache-2.0) | CodeGen model lane |
| `SOLOMON_ENABLE_LOCAL_WORKER` | off | 1 | headless launcher / desktop |
| `SOLOMON_DEVICE_TIER` | from RAM | `SERVER` | `device-tier-capability-router.ts` |
| `SOLOMON_BUDGET_ELECTRON_MB` | 900 | 0 (headless default: no renderer) | `heavy-job-admission.ts` |

## Voice on a server

- **Speech to text** ships in the package. `resources/voice-runtime/stt` holds whisper.cpp v1.9.4 with `GGML_BACKEND_DL`. The Vulkan backend loads when a Vulkan device exists (the 8060S through RADV); otherwise the best CPU backend for the processor loads, up to AVX-512 on Zen 5. The server's whisper lane (`local-voice-sidecar.ts`) is pointed at it automatically.
- **Reply voice (Kokoro-82M, Apache-2.0)** runs on the CPU. To set it up:

  ```bash
  sudo apt install python3-venv
  sudo /opt/Solomon/resources/linux/setup-voice.sh
  ```

  The script builds `/var/lib/solomon/voice/venv-kokoro` from the Mac's pinned requirements, with the CPU torch wheel instead of PyPI's CUDA default. It downloads the weights once, proves a synthesis, and adds `SOLOMON_KOKORO_PYTHON`, `HF_HOME` and `HF_HUB_OFFLINE=1` to the service settings. `--rocm` uses the ROCm torch build instead; that path is unproven on gfx1151.
- **No live microphone loop.** Wake word, mic capture, VAD turn-taking and speaker playback live in the desktop shell (Electron main process), and a closet box has no mic. Devices talk to the server through the console in their own browser. The server reports the desktop voice pipeline as unreported rather than ready.
- **Not built for Linux yet:** the wake-spotter, speaker-ID and Kokoro-onnx executables (macOS PyInstaller builds), FluidAudio/Parakeet, and the Apple Neural Engine Kokoro voice (Apple-only).

## Reaching it remotely: Tailscale

```bash
curl -fsSL https://tailscale.com/install.sh | sh     # installs tailscaled.service, enabled at boot
sudo tailscale up --ssh                              # sign in once; --ssh = shell access over the tailnet
sudo tailscale serve --bg 3001                       # publishes http://127.0.0.1:3001 as https://<host>.<tailnet>.ts.net
tailscale serve status
```

- **Unattended.** `tailscaled` is a system service, so the box rejoins the tailnet after every reboot. In the Tailscale admin console, **disable key expiry** for this machine; otherwise it drops off after the key lifetime (180 days by default). `serve --bg` persists across reboots.
- **Trust.** Tailscale only carries traffic. Requests arrive from `127.0.0.1` with Tailscale's identity headers, and Solomon treats any relayed request as remote, not as you at the desk (`server/src/runtime/local-peer.ts`). Each device pairs once: Settings → Home base & devices → Pair a device. Open that pairing screen from a browser on the box itself, or over `tailscale ssh` with a port forward (`ssh -L 3001:127.0.0.1:3001 solomon-box`), since codes can only be created from the box.
- **Never** publish port 3001 any other way: no `0.0.0.0` bind, no router port forward, no `tailscale funnel`.

`scripts/home-base-link.sh` does the `serve` step from a source checkout. On Linux it needs `sudo`, or a one-time `sudo tailscale set --operator=$USER`.

## Who can authorize what (decide before going live)

The desktop app always runs with principal enforcement. Its per-launch secrets (the desktop nonce and the voice attestation key) are what turn it on. A headless server has no window to hold those secrets, so it runs the server's documented headless posture. That posture is the same as `npm --prefix server start` in [HOME_BASE_SETUP.md](HOME_BASE_SETUP.md). Its rules:

- Callers on the box itself are the owner.
- Remote callers must pair.
- The legacy commit points keep their pre-enforcement rule.

`SOLOMON_CS_ENFORCE=1` turns enforcement on headless (`server/src/runtime/control-surface/contracts.ts`). Then only an `operator_typed` or `owner_voice` principal can confirm a proposal. Test that paired devices can still confirm what you need before relying on it. This is the operator's call: it is a setting, and nothing in this port changes it.

## What is honestly unavailable on a headless Linux box

| Feature | Linux behavior |
|---|---|
| macOS control (AX, screen capture, `say`, TCC panes, iMessage, Contacts) | Reported UNSUPPORTED (darwin-only by nature) |
| Live mic voice loop, tray, windows, Chrome connector host | Desktop shell only |
| Godot render lanes | Refuse with `GODOT_NO_DISPLAY` unless `DISPLAY`/`WAYLAND_DISPLAY` is set (then x11 or wayland, with Vulkan) |
| NeMo guardrails semantic sidecar | Not bundled (its PyInstaller build is macOS-only); reports unavailable |
| Goose agent runtime, knowledge runtime | Not bundled (northstar bootstrap pins macOS builds) |
| Media worker GPU lanes (LTX/Wan/ComfyUI) | `gpu-probe.ts` knows CUDA and MPS only, so this box reports NONE there |
| Blender Cycles GPU | HELD until the ROCm HIP runtime is installed |
| Local SearXNG container | Not started headless; research uses its fallback lane |
