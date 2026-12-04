# Home base setup

**Doctrine (operator, 2026-09-25).** Solomon is keyed to the device it's installed on and uses only that device's compute. Nothing is offloaded to another machine. The home base (HB) runs everything. Your other devices are screens that stream it; they run no model and do no work. At home you use the HB directly.

## 1. Hardware

A Linux tower is a better fit than a laptop plus an external GPU, or a rack server.

| Part | Target | Why |
|---|---|---|
| GPU | NVIDIA with **24 GB+ of video memory** | Blender's fastest renderer (Cycles OptiX) needs NVIDIA, and open image/video models (FLUX, Wan) and fine-tuning tools assume CUDA. Video memory is the limit on all of them |
| RAM | 64–128 GB | Large scenes and simulations; loading models without swapping |
| Storage | 2 TB NVMe | Model files and render caches |
| OS | Headless Ubuntu LTS, wired ethernet | Runs unattended; you stream it |

The quiet, non-CUDA alternative is a Mac Studio with a lot of unified memory.

**Chosen 2026-10-02:** two GMKtec EVO-X2 boxes, one for Robbie and one for Yordi. Each has an AMD Ryzen AI Max+ 395 "Strix Halo", a Radeon 8060S iGPU and 64 GB unified memory, and runs Ubuntu 24.04 headless. LLMs run on the iGPU through Ollama, on Vulkan or ROCm. The trade-off is no CUDA, so the Blender OptiX and CUDA image/video lanes stay held. Setup is in [LINUX_HEADLESS_SERVER.md](LINUX_HEADLESS_SERVER.md); the on-arrival steps are in [EVO_X2_ARRIVAL_CHECKLIST.md](EVO_X2_ARRIVAL_CHECKLIST.md).

## 2. Solomon on the HB

Install Solomon with `./install.sh` (or `npm run setup`), as on any machine ([SETUP.md](../SETUP.md)). It sizes itself to the machine it runs on: `gpu-render-tier.ts` probes `nvidia-smi` and picks OptiX, and `model-memory.ts` sizes local models to the **card's VRAM** (minus 1.5 GB for the CUDA context and stream encoder), not to system RAM. On a single GPU under 48 GB, Blender and a resident model take turns rather than fighting over VRAM. Ollama and Blender run locally, so `blender -b` renders use this GPU.

### Headless launch

**From the installed package (preferred):** `sudo /opt/Solomon/resources/linux/install-server.sh` sets up the
`solomon` systemd service. It runs the same bundled server as the desktop app, restarts it on failure, starts it
at boot, and logs to journald. See [LINUX_HEADLESS_SERVER.md](LINUX_HEADLESS_SERVER.md). The rest of this
section is the source-checkout alternative.

`npm run desktop:run` starts Electron, which needs a display, so a headless HB runs the **server**
directly instead:

```bash
npm run setup                 # once: install + build + models
npm --prefix server start     # serves the API and the operator console on http://127.0.0.1:3001
```

In this mode the server reads `server/.env` (copy `server/.env.example`; `start` also runs without
one), keeps its data under `server/data`, and binds to loopback. Set `PORT` in `server/.env` for
another port. Settings you would put in the desktop app's `<userData>/runtime/.env` go in `server/.env`
here. That includes `SOLOMON_PRIMARY_OWNER_EMAIL`, which you set before the first start. Keep Ollama running as a service
(Ollama's Linux installer sets up an `ollama` systemd service).

To keep Solomon running and restart it on boot, a sample systemd unit (replace the user and path):

```ini
# /etc/systemd/system/solomon.service
[Unit]
Description=Solomon home base (server mode)
After=network-online.target ollama.service
Wants=network-online.target

[Service]
User=<you>
WorkingDirectory=/home/<you>/TSS
ExecStart=/usr/bin/env npm --prefix server start
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`sudo systemctl daemon-reload && sudo systemctl enable --now solomon`. The `node` on the service's
PATH must be 22.13 or newer. If Node came from nvm, put its absolute path in `ExecStart`.

## 3. The link: how your devices reach the HB

`scripts/home-base-link.sh` picks one:

- **Private network (default whenever it's configured): Tailscale.** `tailscale serve` publishes Solomon only on your private network, under a real HTTPS name. Nothing is exposed to the public internet.
- **Cloudflare Tunnel (fallback when Tailscale isn't set up).** Create the tunnel in the Cloudflare dashboard, pointing at `http://127.0.0.1:3001`, and protect its hostname with a Cloudflare Access policy. Then run `CLOUDFLARE_TUNNEL_TOKEN=<token> scripts/home-base-link.sh` (it needs `cloudflared` installed). Set `SOLOMON_CF_TUNNEL_HOSTNAME=<hostname>` in the file Solomon reads: `server/.env` for the headless server, `<userData>/runtime/.env` for the desktop app. Otherwise Solomon can't show the hostname.

`scripts/home-base-link.sh` targets `http://127.0.0.1:$PORT`, where `PORT` comes from **your shell** (default 3001), not from `server/.env`. If Solomon runs on another port, run `PORT=<port> scripts/home-base-link.sh`.

Either way, the link only carries traffic and grants no trust. Both deliver remote requests to Solomon from `127.0.0.1`, and Solomon deliberately does **not** treat them as you at the desk (`server/src/runtime/local-peer.ts`).

## 4. Pairing: what grants trust

1. At the HB, open **Settings → Home base & devices → Pair a device**. You get a one-time code that expires after 10 minutes.
2. On the phone or laptop, open the link it shows (`…/pair.html#code=…`), name the device, and tap **Pair**.
3. That device now has its own revocable owner session, valid for 180 days. Unpair it from the same screen.

Codes can only be created at the HB itself: a paired device can't pair further devices. After 8 wrong guesses, every live code is burned.

## 5. Full desktop streaming (Blender's own UI, anything on screen)

For hands-on work, stream the HB's actual screen:

- **HB:** install [Sunshine](https://github.com/LizardByte/Sunshine). It uses the GPU's hardware encoder, so streaming barely costs render time.
- **Devices:** install [Moonlight](https://moonlight-stream.org) (iOS, Android, macOS, Windows, Linux).
- **Over the private network only.** Point Moonlight at the HB's Tailscale address. Never forward Sunshine's ports on your router or put them behind the Cloudflare fallback.

Use Solomon's console in a browser (step 4) for everyday work, and Moonlight when you need the full desktop.
