# Solomon on Linux: resources/linux

| File | What it is |
|---|---|
| `solomon-server` | Runs the installed Solomon runtime with no window. `--print-plan` shows the resolved layout and env (no secrets); `--wait-healthy N` waits for `/api/health`. |
| `install-server.sh` | `sudo ./install-server.sh [--profile strix-halo-64gb] [--ollama-dropin] [--owner-email you@example.com] [--no-start]`. Creates the `solomon` user, writes `/etc/solomon/solomon.env` once, then installs, enables and starts `solomon.service`. |
| `solomon.service` | System unit: always restarts, starts at boot, counts as up only when health answers, logs to journald (`journalctl -u solomon -f`). |
| `solomon-user.service` | The same as a user unit, for a desktop that also uses the window app. |
| `solomon.env.example`, `profiles/strix-halo-64gb.env` | Settings for `/etc/solomon/solomon.env`. |
| `ollama-solomon.conf` | Ollama drop-in: Vulkan iGPU, residency, no Ollama cloud. |
| `setup-voice.sh`, `voice/` | Server-side Kokoro reply voice (a CPU torch venv). |
| `proof-server.sh` | Checks the service on this machine. `--wav speech.wav` also sends a transcription through it. |

Full guide: `docs/LINUX_HEADLESS_SERVER.md` in the Solomon repository. On-arrival steps for the EVO-X2: `docs/EVO_X2_ARRIVAL_CHECKLIST.md`.
