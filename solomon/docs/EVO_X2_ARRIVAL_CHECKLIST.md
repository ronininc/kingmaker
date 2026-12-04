# EVO-X2 arrival checklist (one box = one owner: Robbie's, then Yordi's)

Run top to bottom on each box. Every step has a pass line. If a step fails, stop and record the output; do not skip ahead. Guide: [LINUX_HEADLESS_SERVER.md](LINUX_HEADLESS_SERVER.md). What was already proven without hardware: [LINUX_PROOF_REPORT_2026-10-02.md](LINUX_PROOF_REPORT_2026-10-02.md).

**Before you start.** Know the owner email for this box. There are two ways to get the `.deb`:

- **Quick:** the build from the Mac VM, `solomon-desktop_1.0.0_amd64.deb` (sha256 `22117ee0444097cd5a1279052ccf478e0aae13e59defeadee4d4b662f4695e4d`). Its whisper.cpp is CPU-only (AVX2), because the Vulkan module could not finish compiling under emulation.
- **Full (recommended):** after step 5, build the package on the box itself, where everything compiles natively in minutes:

  ```bash
  sudo apt install build-essential cmake git libvulkan-dev glslc python3 nodejs
  # Node 24 from nodejs.org if the distro's is older than 22.13
  git clone <private TSS repo> && cd TSS && git checkout feat/linux-headless-server
  npm ci && npm --prefix server ci && npm --prefix app ci
  node scripts/solomon-build-voice-runtime-linux.mjs --fetch
  npm run package:linux
  ```

  The `--fetch` step builds whisper.cpp with Vulkan plus every CPU level, then transcribes a sample. **Pass:** it prints `smoke: "And so my fellow Americans…" … on Vulkan0`. Then use `desktop/dist/solomon-desktop_1.0.0_amd64.deb` in step 7.

## A. Firmware and OS (keyboard + screen attached once)

1. **BIOS.** Set the UMA frame buffer / iGPU memory to the minimum (512 MB). Enable "power on after AC loss". Leave IOMMU at its default. **Pass:** the setting reads 512 MB after saving.
2. **Install Ubuntu Server 24.04 LTS.** Use wired ethernet, enable OpenSSH, and use the whole 1 TB disk. Then install the HWE kernel and Mesa:

   ```bash
   sudo apt install linux-generic-hwe-24.04 mesa-vulkan-drivers vulkan-tools libvulkan1 python3-venv curl jq
   ```

   Reboot. **Pass:** `uname -r` is 6.14 or newer.
3. **GPU memory window (GTT).** In `/etc/default/grub`, set:

   ```
   GRUB_CMDLINE_LINUX_DEFAULT="amdgpu.gttsize=57344 ttm.pages_limit=14680064"
   ```

   Then run `sudo update-grub` and reboot. **Pass:** `cat /sys/class/drm/card*/device/mem_info_gtt_total` prints a value of about 60,000,000,000.
4. **The iGPU is visible.** Run `vulkaninfo --summary | grep -E "deviceName|driverName"` and `free -g`. **Pass:** the output shows `AMD Radeon 8060S` with driver `radv`, and `free -g` shows about 62 GB total.

## B. Remote access first (so the screen can go away)

5. **Tailscale.**

   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up --ssh
   ```

   Sign in. Then, in the admin console, open this machine → **Disable key expiry**. **Pass:** `tailscale ssh <box>` works from your laptop after a `sudo reboot`.

## C. Ollama on the iGPU

6. **Install.** Run `curl -fsSL https://ollama.com/install.sh | sh`. **Pass:** `systemctl is-enabled ollama` prints `enabled`.

## D. Solomon

7. **Install.** Run:

   ```bash
   sudo apt install ./solomon-desktop_1.0.0_amd64.deb
   sudo /opt/Solomon/resources/linux/install-server.sh --profile strix-halo-64gb --ollama-dropin --owner-email <owner>
   sudo systemctl restart ollama
   ```

   **Pass:** the script ends with `solomon.service is active (health answered)`.
8. **Health and supervision.** Run `sudo /opt/Solomon/resources/linux/proof-server.sh --wav <any speech wav>`. It checks: enabled, active, `Restart=always`, health, loopback-only port, a restart after `SIGKILL`, and the WAV transcribed by the service's own whisper lane. It also records the amdgpu, KFD, Ollama and Tailscale facts. **Pass:** `PROOF: all checks passed`. Keep the output for step 18.
9. **Boot persistence.** Run `sudo reboot`, wait 3 minutes, then `curl -s http://127.0.0.1:3001/api/health` over `tailscale ssh`. **Pass:** `"ok":true` with no login on the box.
10. **Models.** Run:

    ```bash
    for m in qwen3:0.6b qwen3:1.7b qwen2.5-coder:1.5b llama3.2:3b qwen3:8b qwen2.5-coder:7b qwen3:14b nomic-embed-text qwen3:30b-a3b; do ollama pull "$m"; done
    ```

    **Pass:** all pull, and `df -h /` still shows over 800 GB free.
11. **Ollama is on the GPU.** Run `ollama run qwen3:30b-a3b "say hi" --verbose`, then `ollama ps`. **Pass:** `ollama ps` shows `100% GPU`, and the eval rate is at least 30 tokens/s. Community reports are 40–60 tokens/s for a 30B MoE. If it shows CPU, check `journalctl -u ollama | grep -iE "vulkan|gpu"` and whether `OLLAMA_IGPU_ENABLE=1` is in effect (`systemctl show ollama -p Environment`).
12. **Solomon sees the GPU.** Run:

    ```bash
    cat /sys/class/kfd/kfd/topology/nodes/*/properties | grep -E "gfx_target_version|cpu_cores_count|simd_count"
    ```

    **Pass:** one node has `gfx_target_version 110501`, `simd_count` above 0 and `cpu_cores_count` above 0. That combination makes `gpu-render-tier.ts` report "AMD Radeon gfx1151 (integrated)", unified. If `cpu_cores_count` is 0 there, the APU heuristic falls back to the 512 MB carve-out rule. Record the values either way.
13. **A typed turn answered locally.** Open the console from your laptop (step 15), ask "what is 17 times 23", and watch `journalctl -u solomon -f`. **Pass:** the answer is 391, served by a local Ollama model (no cloud provider is configured).

## E. Voice

14. **Speech to text (packaged whisper.cpp).** Run:

    ```bash
    /opt/Solomon/resources/voice-runtime/stt/whisper-cli \
      -m /opt/Solomon/resources/voice-runtime/models/stt/ggml-base.bin \
      -f <any 16 kHz wav> -nt 2>&1 | grep -E "Vulkan|text"
    ```

    **Pass:** `ggml_vulkan: 0 = AMD Radeon 8060S (RADV GFX1151)` appears and the transcript is right. CPU-only is a FAIL of the Vulkan path, not of STT.

    Then run `sudo /opt/Solomon/resources/linux/setup-voice.sh` followed by `sudo systemctl restart solomon`. **Pass:** the script prints `kokoro synthesis ok`, and `curl -s -X POST http://127.0.0.1:3001/api/voice-tts/warm` returns `"ok":true` with `"engine":"kokoro"`.

## F. Remote console and pairing

15. **Publish to the tailnet.** Run `sudo tailscale serve --bg 3001`, then `tailscale serve status`. **Pass:** `https://<box>.<tailnet>.ts.net` opens the console from your laptop. It must not open from a device outside the tailnet.
16. **Pair.** On the laptop, run `ssh -L 3001:127.0.0.1:3001 <box>` and open `http://127.0.0.1:3001` → Settings → Home base & devices → Pair a device. Open the pairing link on the phone. **Pass:** the phone uses the console through the `ts.net` URL. Unpair and re-pair once.
17. **Decide enforcement.** Read "Who can authorize what" in the guide. Either leave the default, or set `SOLOMON_CS_ENFORCE=1` in `/etc/solomon/solomon.env` and restart. Test that a paired device can still confirm a proposal. **Pass:** the decision and its result are written down.

## G. Record

18. Paste each step's pass line, plus the outputs from steps 11, 12 and 14, into a new section of `LINUX_PROOF_REPORT_2026-10-02.md` ("On-hardware results, box N"). Commit it on the Linux branch.
