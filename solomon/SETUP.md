# Run Solomon on a new machine

A clone has the code but **none of the large local data**: dependencies, local models, per-device
embeddings and the browser runtime are all gitignored. The installer downloads them and **sizes the
install to the machine it runs on**. It reads RAM and platform and pulls the local-model tier that fits.

> This is a **private** repo. You need repo access to clone it; a link alone won't work.

## Requirements

| | |
|---|---|
| **Node.js** | **22.13 or newer** (24 LTS recommended; `.nvmrc` = 24). Every `package.json` declares `engines.node >=22.13.0`. When Node is missing or too old, `./install.sh` installs `node@24` with Homebrew. On a bare Mac with no Homebrew it **offers to install Homebrew** first (see below); a run nobody can answer stops and prints the exact commands. |
| **Ollama** | Solomon's local text-model inference runtime. `./install.sh` installs the executable and provisions model weights inside Solomon-managed runtime storage. It is not Solomon's STT/TTS stack; voice uses the separately staged Whisper/FluidAudio/Kokoro runtime. |
| **macOS** | Xcode command-line tools (`xcode-select --install`). `./install.sh` opens the install dialog and **waits** for it (up to 30 minutes, then says what to do), so you do not have to re-run it. Apple silicon needs a native arm64 terminal and Node, not Rosetta. The installer stops if it finds Rosetta. |
| **Disk** | Base install: **15 GB free** on a first run, or 8 GB plus the models to pull if that is larger (a re-run only counts what it still downloads). `--full`: at least **30 GB free** on a first run. Every script checks free space *before* it downloads anything and stops early if there isn't enough. Set `SOLOMON_MIN_FREE_GB=<GB>` to use your own floor (`0` turns the check off). On an 8 GB Mac, swap shares the same disk, so leave headroom. |

## macOS and Linux: two lines

```bash
git clone https://github.com/ronininc/TSS.git && cd TSS
./install.sh
```

`./install.sh` checks each prerequisite and installs what it safely can: Xcode tools (macOS), Node 24
(if needed) and Ollama. It never runs `sudo` itself; Ollama's own Linux installer may ask for your
password, and the script tells you before it runs.

**On a brand-new Mac** (nothing installed) the same two lines are enough:
- **Xcode command-line tools:** a system dialog opens; click Install. The script waits and carries on by itself
  (`SOLOMON_CLT_WAIT=<seconds>` changes the 30-minute limit).
- **Homebrew:** with Node missing and no Homebrew, it asks `Install Homebrew now? [Y/n]` and runs Homebrew's
  **official** installer. That installer asks for your **Mac login password** (it uses `sudo` to create
  `/opt/homebrew`); the script says so before it starts. Answer `n`, or run without a terminal, and it stops with
  the exact command instead of installing anything.
- **New terminals:** Homebrew on Apple silicon and Homebrew's `node@24` are not on a new terminal's `PATH`, so a new
  terminal would say `command not found: npm`. The script asks to add **one marked block** to `~/.zprofile`
  (`# >>> Solomon … >>>` … `# <<< Solomon <<<`; delete it to undo). A re-run replaces the block, never duplicates it.
  `SOLOMON_NO_PROFILE_EDIT=1 ./install.sh` never edits it; a non-interactive run edits it only with
  `SOLOMON_PROFILE_EDIT=1`.
- **`./solomon`:** the repo root has a launcher that puts Homebrew and Node 24 on `PATH` itself and then runs
  `npm run desktop:run`. It works from **any** terminal, with or without the profile block:
  `~/TSS/solomon` (extra arguments go to `desktop:run`, e.g. `./solomon --require-voice`).
- **Voice is on by default** on an Apple-silicon Mac: after the base setup, the script asks once
  (`Install voice now? [Y/n]`, about 15 GB of downloads and builds, about 8 GB on an 8 GB Mac, 20–45 minutes) and
  provisions the **voice bundle** (wake word, speech-to-text, text-to-speech) and stages the packaged voice runtime. It is exactly the bundle
  the 8 GB RAM tier selects for `--full`, run through the same provisioner
  (`SOLOMON_PROVISION_BUNDLES=voice npm run provision`, with `SOLOMON_PROVISION_SKIP_SETUP=1` so the base setup is not
  repeated), so its disk check and the Homebrew upgrade consent apply. Skip it with `./install.sh --no-voice` or
  `SOLOMON_SKIP_VOICE=1`; a non-interactive run installs it only with `SOLOMON_VOICE=1`. A skipped or failed voice
  step never fails the install: the last lines say **`VOICE NOT INSTALLED — run: ./install.sh --voice`** and why.
  `./install.sh --voice` runs only the voice bundle.
- **Launch:** at READY it asks `Launch Solomon now? [Y/n]` and starts `./solomon` (only when you are at the
  keyboard; `SOLOMON_NO_LAUNCH=1` turns the question off). `npm run setup` asks the same at its READY.

On macOS with a Homebrew Ollama, it starts Ollama as a **persistent service** (`brew services start ollama`)
capped at one loaded model and one request at a time (`OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`).
The service receives `OLLAMA_MODELS=<userData>/runtime/models/ollama`, so models pulled by Solomon are owned by
Solomon's bootstrap runtime instead of silently accumulating in the shared `~/.ollama` directory. Set
`SOLOMON_OLLAMA_MODELS_DIR` only when intentionally relocating that managed store.

Then it runs `npm run setup` (the device-adaptive setup):
1. `npm ci` for the root, then it checks that the **Electron binary** was really downloaded and repairs it
   if not (see [Troubleshooting](#troubleshooting)).
2. `npm run build:all`: server + app + desktop runtime.
3. If Ollama isn't answering, setup starts it with the same caps. Then it pulls the
   [model tier](#local-models-per-device) that fits this machine.
4. Downloads the per-device **embeddings from Hugging Face** into
   `<userData>/runtime/data/models/static-embedding` (see [Where things live](#where-things-live)). This needs network.
5. Installs **Playwright Chromium** (~250 MB) into `<userData>/runtimes/playwright-browsers`.
   Skip it with `SOLOMON_SKIP_BROWSER_INSTALL=1`.
6. **Voice:** on macOS arm64, setup stages the voice runtime when the voice bundle is provisioned. Otherwise
   it reports `VOICE NOT INSTALLED — run: ./install.sh --voice` (under `./install.sh`, the voice step runs right
   after setup). Typed Solomon works without it.

It never fakes a green step. The last line says **READY**, **NOT READY** (with the exact next command)
or **FAILED**. Setup's exit codes:

| Exit | Meaning |
|---|---|
| `0` | READY: built, and at least one local model is installed in the running Ollama |
| `1` | An install/build step failed (the real error is printed above the report), Node is too old, or there isn't enough free disk |
| `3` | **NOT READY**: built, but no local model is installed (Ollama missing or down, or every pull failed). Fix Ollama, then run `npm run setup -- --models-only` |
| `4` | (`./install.sh --full` / `npm run provision` only) READY for typed use, but some `--full` components did not provision. Re-run; finished steps are verified and skipped |

Re-run any time; finished steps are skipped. To re-pull models, embeddings and the browser **without**
reinstalling or rebuilding:

```bash
npm run setup -- --models-only
```

Then launch:

```bash
./solomon              # from any terminal: sets PATH for Homebrew + Node 24, then runs npm run desktop:run
npm run desktop:run    # the same, when node/npm are already on this terminal's PATH
```

`desktop:run` checks before it opens Electron:
- **Runtime bundle** (hard): `npm run build:all` must have completed.
- **Ollama** (hard): the pinned model `qwen3:0.6b` must be installed. If a local Ollama is installed but
  not running, `desktop:run` starts it with the same caps. `SOLOMON_OLLAMA_AUTOSTART=0` turns that off.
  If your Ollama isn't on `http://localhost:11434`, set `SOLOMON_OLLAMA_ENDPOINT`.
- **Voice** (soft): with no voice runtime it prints a **WARN** and launches **typed Solomon**. Use
  `npm run desktop:run -- --require-voice` (or `SOLOMON_REQUIRE_VOICE=1`) to refuse launching without
  voice, e.g. on a demo machine. `--allow-degraded-voice` is still accepted but does nothing.
- **Coder** (soft): the coder model is set only to one that is installed: `qwen2.5-coder:1.5b`, or
  `qwen2.5-coder:7b` on 16 GB+.

Run the checks alone: `npm run desktop:run:preflight`. If port 3001 is taken, launch with
`SOLOMON_DESKTOP_PORT=<free port> npm run desktop:run`.

### The 8 GB Mac
1. `./install.sh`. This gives you Solomon with `qwen3:0.6b`, `qwen3:1.7b` and `qwen2.5-coder:1.5b` (about 2.9 GB of
   models), and, when you answer Yes (the default), **voice**: the voice bundle, the same one `--full` provisions on a
   machine under 12 GB (no agent frameworks, no media or geo engines, no Homebrew casks). Under 12 GB it is the
   **lean** voice bundle: only what the voice runtime is built from (see `--full` below), about 12 GB free on a
   first run instead of 30.
2. Launch: answer Yes to `Launch Solomon now?`, or later run `./solomon` from any terminal.
3. Skipped voice, or it failed? The installer ended with `VOICE NOT INSTALLED — run: ./install.sh --voice`; run that.
   Until then `desktop:run` prints a voice **WARN** and launches typed Solomon.
4. Keep at least the free space the preflight asks for; APFS swap uses the same disk. Swap needs 20–30 GB of
   breathing room, so while Solomon runs, free space under 20 GB (`SOLOMON_DISK_FLOOR_GB`; `0` turns it off)
   pauses background renders, builds and model loads until space is freed. Voice keeps working, and the server
   log and the console feed get one line about it. The knowledge library's disk check also keeps 25 GB free for swap on top of
   its ~40 GB working set (`SOLOMON_KNOWLEDGE_SWAP_RESERVE_GB`); `node desktop/knowledge-provision.mjs --preflight`
   prints the verdict.
5. **Lean mode** (the default on an 8 GB Mac): models load when a turn needs them and leave memory 3–5 minutes
   after their last use, instead of staying loaded for 30 minutes to 2 hours. A voice turn starts loading the small
   model while you are still speaking. Switch any time, from a terminal or by voice:
   - `npm run solomon:mode -- lean`, `npm run solomon:mode -- full`, `npm run solomon:mode -- status` (add `--json`
     for a script). This works on macOS, Linux and Windows, whether or not Solomon is running. It edits
     `SOLOMON_RUNTIME_PROFILE` in the runtime `.env`, and a running Solomon picks it up at its next launch.
   - Say or type **"Solomon, go lean"**, **"go full"** or **"what mode are you in"**. "Go lean" runs at once for
     the owner. "Go full" holds more memory, so Solomon reads it back and waits for your yes. The change applies
     straight away; the speech models switch over at the next launch.
   Full is how Solomon ran before lean existed. Any setting you set yourself in the runtime `.env` (for example
   `SOLOMON_VOICE_PIN_KEEP_ALIVE=2h`) wins over the mode; `status` lists each setting and where it comes from.
6. Two read-only reports show what to clear and what to quit. They never delete, move or quit anything; you run
   the commands yourself. `npm run solomon:disk-report` lists the biggest folders first (Docker's disk image,
   caches, models), with the exact commands and the Spotlight exclusion steps. WhatsApp data appears there with
   its size only, marked PROTECTED, and is never a cleanup candidate. `npm run solomon:background-report` lists
   the apps holding the most memory, with the exact quit option for each.

### `--full`: voice and the heavier engines (sized to your RAM)

```bash
./install.sh --full          # = npm run provision
```

`--full` runs `npm run provision`. It chooses engine **bundles** by RAM:

| RAM | Bundles provisioned |
|---|---|
| under 12 GB | voice |
| 12–24 GB | voice + agent frameworks |
| 24–48 GB | voice + agent + media |
| 48 GB+ | voice + agent + media + geo |

Under 12 GB the voice bundle is **lean** (`SOLOMON_VOICE_BUNDLE=lean|full` overrides). It provisions only what the
packaged voice runtime is built from:
- whisper.cpp, fluid-audio, venv-wake and venv-kokoro-onnx;
- the sherpa-onnx and kokoro sources, whose licence texts ship inside the runtime;
- CLI-Anything (see below).

It leaves out the PyTorch `venv-kokoro` (~5 GB), `venv-fasterwhisper`, `venv-pipecat`, and the faster-whisper,
WhisperLive, pipecat, espeak-ng, piper1-gpl and livekit-agents sources. No macOS code path runs them. Its first-run
disk check asks for what it will write, plus 5 GB for macOS swap, instead of the 30 GB floor. If an earlier full
run left those folders on disk, the provisioner lists them with their size, and you delete them yourself.

For those bundles it clones the pinned upstream repos (`docs/provisioning/upstream-inventory.json`) into
`.solomon-upstreams/`. It builds the Python venvs from `docs/provisioning/venv-requirements/`
(Python 3.12, and 3.13 for one venv, via `uv` or Homebrew Python). It builds **whisper.cpp**
(`.solomon-upstreams/whisper.cpp/build/bin/whisper-cli`), downloads the voice model files into
`.solomon-models/`, and on macOS arm64 builds the packaged voice runtime. Then it runs the base
setup. Re-runs verify each piece and repair only what is broken. Override the bundle choice with
`SOLOMON_PROVISION_BUNDLES=voice,media`. Preview every command without running anything:
`SOLOMON_PROVISION_DRY_RUN=1 npm run provision`.

Every full installation also provisions the pinned Apache-2.0 CLI-Anything source and
`cli-anything-hub` inside Solomon's managed upstream runtime. Solomon can use the hub's complete
downstream `list`, `search`, `info`, `install`, `update`, `uninstall`, and `launch` surface after a
ROOT-authorized Solomon workflow. CLI-Anything receives no reciprocal authority into Solomon;
the originating Solomon session, tenant, and audit receipt remain the control boundary.

- **macOS needs Homebrew** for `--full` (compilers, cmake, Python, `uv`; <https://brew.sh>). Plain
  `./install.sh` works without it. Homebrew somewhere other than `/opt/homebrew` or `/usr/local`:
  `SOLOMON_BREW=/path/to/brew ./install.sh` (`SOLOMON_BREW=none` runs as if Homebrew were absent). Homebrew installs **only what the selected bundles need**. For a
  voice-only 8 GB Mac that is `cmake`, `jq`, `python@3.12`, `python@3.13`, `uv`, `portaudio` and `sox`.
  Anything already installed is left alone.
- **Homebrew consent:** if installing a formula would make Homebrew **upgrade** a formula you already
  have (for example a shared dependency), nothing is installed. The script names those formulae. Upgrade them yourself,
  or allow it for one run: `SOLOMON_BREW_ALLOW_UPGRADE=1 ./install.sh --full`.
- The **packaged voice runtime is built on macOS arm64 only**. On Linux, `--full` provisions the
  sources, venvs and whisper.cpp, but reports the packaged runtime as HOLD.
- **Homebrew whisper.cpp:** `desktop:run` also accepts `brew install whisper-cpp`'s `whisper-cli` at
  `/opt/homebrew/bin` or `/usr/local/bin` as the speech-to-text binary. Those two and the pinned build that
  `--full` makes are the only places it looks; with none of them it names both fixes. It still needs the wake-word venv and model
  files from `--full` (or `SOLOMON_WAKE_PY` / `SOLOMON_WAKE_MODEL_DIR` / `SOLOMON_STT_MODEL`
  pointing at your own).

### Prefer to run the steps yourself?

```bash
# prerequisites: Node 22.13+ (24 LTS), Ollama, (macOS) xcode-select --install
# 1. start Ollama first: open the Ollama app, or run `ollama serve` in a second terminal
npm run setup          # install + build + pull the fitting models + embeddings + browser runtime
npm run desktop:run    # launch
```

If Ollama is installed but not running, `npm run setup` starts it for you. You still need Ollama
running whenever you use Solomon.

## Windows

`install.sh` does not run under Git Bash/MSYS/Cygwin; it stops and points here. Install the
prerequisites from PowerShell:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Ollama.Ollama
winget install Git.Git
```

Open a **new** terminal (so the new PATH applies), then use either route:

- **Desktop app (same as macOS/Linux):** `npm run setup` then `npm run desktop:run`. Voice is typed-only
  on Windows. The voice runtime is macOS arm64 only.
- **Browser launcher:** double-click `Solomon-Setup.bat` once, then `START-SOLOMON.bat`. This route
  uses `server\.env` (copied from `server\.env.example`) and runs Solomon in your browser. The dashboard
  is at <http://localhost:4000> and the operator console at <http://localhost:3001> (after you click
  "Start Solomon"). `STOP-SOLOMON.bat` stops it; `LAUNCH-SOLOMON-FIRST-RUN.bat` runs setup when
  needed and then starts it. This route does not pull Ollama models, so pull one yourself:
  `ollama pull qwen3:0.6b`.

The `.bat` files are unsigned local scripts. If Windows SmartScreen blocks one, click **More info →
Run anyway**.

## Linux

- `./install.sh` works as on macOS (the voice runtime is not built on Linux, so Solomon is typed-only there).
- A desktop package: `npm run package:linux` builds `desktop/dist/*.AppImage` and a `.deb`. The
  AppImage needs FUSE 2: `sudo apt install libfuse2` (Ubuntu 24.04: `libfuse2t64`), or run it with
  `--appimage-extract-and-run`. On Debian/Ubuntu the `.deb` needs no FUSE.
- **Headless machine / home base:** don't use `desktop:run` (Electron needs a display). See
  [docs/HOME_BASE_SETUP.md](docs/HOME_BASE_SETUP.md#headless-launch).

## First run

The app opens a **"Get Solomon Ready"** screen.

- **Microphone** is the only permission that blocks *Continue*. **Full Disk Access** (reads Messages
  for the iMessage lane) and **Accessibility** (governed clicks/keys) are *recommended*. Camera,
  Notifications, Contacts, Calendar, Screen Recording and Automation are optional. macOS asks *you*;
  an app can't grant these itself. Full Disk Access, Accessibility, Screen Recording and Automation are macOS
  System Settings toggles; they do not apply on Windows or Linux.
- **Dev launch from a terminal (macOS):** with `npm run desktop:run`, macOS gives the permissions to
  the **terminal app that launched it** (Terminal, iTerm2, VS Code), not to "Solomon". The first-run
  permission screen names that app, and gives its reset command when it knows the app's bundle id. Look for that
  app in System Settings → Privacy & Security. Granting Full Disk Access or Accessibility to a
  terminal grants it to every command run from that terminal. For those two, use the packaged, signed
  `Solomon.app` (see [Opening a private build](#opening-a-private-mac-build-on-another-mac)). If the
  mic was denied, reset the terminal's entry and relaunch, for example
  `tccutil reset Microphone com.apple.Terminal` (iTerm2: `com.googlecode.iterm2`, VS Code:
  `com.microsoft.VSCode`). For the packaged app see
  [docs/SOLOMON_MIC_FIX_RUNBOOK.md](docs/SOLOMON_MIC_FIX_RUNBOOK.md).
- **Your owner account is created automatically** on first launch: the local ROOT account, with no password
  on this machine. Its email is `SOLOMON_PRIMARY_OWNER_EMAIL` if you set it **before the first launch**
  (`SOLOMON_PRIMARY_OWNER_EMAIL=you@example.com npm run desktop:run`), otherwise `owner@solomon.local`.
  The first-run screen names the account it created. To change it later, you need a fresh runtime
  folder (see [Where things live](#where-things-live)).
- **Web research is on by default.** To ground and cite answers, Solomon sends the text of your factual
  questions to public sources (Wikipedia, Bing, DuckDuckGo, Marginalia, Mojeek and, for news, Google
  News) through its read-only, audited internet lane. First run tells you this. Turn it off in
  **Settings → Connectors**, or keep Solomon fully local with `SOLOMON_INTERNET_ACCESS=0` in the
  runtime `.env` and restart.
- **An external-brain key is optional.** Add Claude/ChatGPT/other keys under **Set up accounts →
  "Advanced: set up an outside connector manually"**, or later in **Settings → Connectors**. A pasted
  key is first shown as "config-hold": recognized and drafted, not live until the connector checks
  pass. **Stay In Safe Local Mode** continues with local models only.
- **Back up your sealing keys.** Saved logins and connector credentials are encrypted with keys created on
  first launch in `~/.solomon-secure/keys/` (`runtime-seal.key`, `credentials-vault.key`); on Windows
  `%LOCALAPPDATA%\SolomonSecure\keys\`. Without them those secrets can't be recovered. Back that
  folder up, or set your own 32-byte `SOLOMON_SEALING_KEY` / `SOLOMON_VAULT_KEY` before the first launch.

## Where things live

`<userData>` is the desktop app's folder (`SOLOMON_USER_DATA_DIR` overrides it):

| OS | `<userData>` for `npm run desktop:run` |
|---|---|
| macOS | `~/Library/Application Support/solomon-desktop` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/solomon-desktop` |
| Windows | `%APPDATA%\solomon-desktop` |

- **Settings:** `desktop:run` and the packaged app read **only** `<userData>/runtime/.env` (written on
  first launch), plus the credentials you add in Settings → Connectors. `server/.env` is read only when
  you run the server directly (`npm --prefix server run dev|start`, or the Windows `.bat` launcher). A
  `server/.env` does nothing for the desktop app.
- **App data** (database, first-run state): `<userData>/runtime/data`. To start over, quit Solomon and
  move `<userData>/runtime` aside. That also resets the owner account.
- **Ollama reasoning/code models:** `<userData>/runtime/models/ollama`. These are Solomon runtime assets;
  uninstall/backup tooling should treat them with the rest of Solomon, not as a shared `~/.ollama` library.
- **Embeddings:** `<userData>/runtime/data/models/static-embedding`. **Browser:** `<userData>/runtimes/playwright-browsers`.
- **Voice sources and models** (`--full`): `.solomon-upstreams/` and `.solomon-models/` in the clone
  (`SOLOMON_UPSTREAM_ROOT` / `SOLOMON_MODEL_ROOT` override).

## Local models per device

| RAM | Models `npm run setup` pulls |
|---|---|
| under 12 GB (the floor) | `qwen3:0.6b`, `qwen3:1.7b`, `qwen2.5-coder:1.5b` |
| 12–24 GB | + `llama3.2:3b` |
| 24–48 GB | + `qwen3:8b`, `qwen2.5-coder:7b` |
| 48 GB+ | + `qwen3:14b`, `qwen2.5-coder:7b` |

`qwen3:1.7b` (about 1.4 GB on disk) is the Goose agent's default and the model that writes decision summaries.
Downloading it does not slow the Mac; loading it into memory can. So on a machine under 12 GB, Solomon loads
it only when there is room: measured free memory must cover the model (about 2.4 GB with its working memory, once Ollama has reported its size)
plus a 640 MiB (0.7 GB) safety margin, macOS must report no memory pressure, swap must not be growing, and no render, coder
model or other heavy job may be running. Otherwise that turn uses `qwen3:0.6b` and the server log says why,
for example `qwen3:1.7b skipped: only 1.8 GB free, needs 3.0 GB — used qwen3:0.6b`. When it does load, it
unloads 3 minutes after its last use. `SOLOMON_QWEN17_ALWAYS=1` always loads it; `SOLOMON_QWEN17_ALWAYS=0`
never loads it on a machine under 12 GB. Machines with 12 GB or more load it as before.

Override the set with `SOLOMON_SETUP_MODELS="a,b,c"`. `desktop:run` always pins `qwen3:0.6b` as the
reasoning/voice model (`SOLOMON_OLLAMA_MODEL` overrides it). Heavier reasoning can use an external
brain once you add a key.

Preview what setup would do on this machine, without installing anything:
`SOLOMON_SETUP_DRY_RUN=1 npm run setup`.

## Optional extras

- **Native agent + knowledge runtime (Goose, Docling, MediaPipe, Activepieces catalog):**
  `npm run solomon:bootstrap-northstar-tools`. It is optional: typed Solomon, `desktop:run` and a local
  build work without it. A build only requires it with `SOLOMON_RELEASE_SIGNING=required` or
  `SOLOMON_REQUIRE_NATIVE_AGENT_RUNTIME=true`. It runs on **macOS arm64 only** and needs `uv`
  (installed by `--full`, or `brew install uv`), a Swift toolchain (Xcode) for a ~30-minute build, and
  optionally Docker (for the SearXNG/ArchiveBox images; skipped with a warning when Docker isn't running). Its
  Ollama models follow the same RAM tiers as setup: `qwen3:0.6b` and `qwen3:1.7b` on every machine, plus
  `qwen3.5:2b` from the 12 GB tier up. On an 8 GB Mac it skips `qwen3.5:2b` and says so (the model, the tier,
  and the override). To pull it anyway: `SOLOMON_NORTHSTAR_FORCE_MODELS=1 npm run solomon:bootstrap-northstar-tools`
  (an install-time switch only).
  Preview what it would do on this machine, without installing anything:
  `npm run solomon:bootstrap-northstar-tools -- --plan`.
- **Poe (free external AI):** optional and off by default. Get a key at **poe.com/api_key**, then in the app
  open **Settings → Providers → Poe — free external AI**: paste the key, pick a bot (or **List models**),
  **Test connection**, **Turn Poe on**, and approve the "Poe (external AI)" permission. Needs Online Mode.
  Prompts sent to Poe leave this machine and spend your Poe points; if Poe is off, blocked, out of points,
  or rate-limited, the local model answers. Details: [docs/SOLOMON_KEYS_TO_SET.md](docs/SOLOMON_KEYS_TO_SET.md) (A3b).
- **External coding agents (Aider / OpenCode):** off unless you set `SOLOMON_EXTERNAL_CODER=aider`,
  `opencode` or `auto` and install the CLI. They run only against your **local** Ollama coder.
  `qwen2.5-coder:3b` is **refused** (its weights are non-commercial); use `qwen2.5-coder:1.5b`. Details: [docs/LOCAL_CODING_SOVEREIGNTY.md](docs/LOCAL_CODING_SOVEREIGNTY.md).
- **Contrast model:** `SOLOMON_CONTRAST_MODEL=<installed Ollama model>` compares each answer with a
  second local model and attaches the difference as an **advisory** marker. It is off by default,
  local only, never replaces the answer, and waits when memory is short. It costs a second inference, so
  leave it off on 8 GB.
- **Ronin Atlas (live globe, formerly God's Eye):** not installed by setup. Until it is, "show me London" answers with an
  OpenStreetMap map of the place. Say "use Ronin Atlas …" (or the older "use God's Eye …") and the Ronin Atlas pane offers a **Set up Ronin
  Atlas** button (owner only, needs Online Mode). It downloads the pinned upstream (about 150–250 MB,
  roughly 400–600 MB on disk; no keys). It skips puppeteer's Chrome download (`PUPPETEER_SKIP_DOWNLOAD=1`).
  From a terminal: `npm run solomon:gods-eye-setup`. Upstream asks for Node 24.14+ (or 26), and setup
  warns on anything else. Some of its data layers are non-commercial (TeleGeography cables, CC BY-NC-SA):
  use them yourself, but don't put them in anything you sell. It installs to
  `~/Library/Caches/Solomon/upstream-tools/gods-eye-full`, or to `SOLOMON_GODS_EYE_APP_ROOT` (the older
  `SOLOMON_GODS_EYE_ROOT` still works). Solomon starts it only in Online Mode. It stops it after 20 idle
  minutes (`SOLOMON_GODS_EYE_IDLE_MINUTES`, `0` = keep running), so it does not stay in memory next to the local model.

## Opening a private Mac build on another Mac

`npm run package:mac` builds `desktop/dist/mac-arm64/Solomon.app` plus a dmg and zip — about **8 GB** of output,
and it checks for ~11 GB free before building anything. To build **only the app** you install (~0.8 GB, about a
minute on an M3 once the prep build is done; checks for ~3 GB free):

```bash
SOLOMON_MAC_TARGET=dir npm run package:mac
```

The check refuses with nothing built when the disk is short (`SOLOMON_MIN_FREE_GB=<GB>` overrides it, 0 disables it).
Every successful package also writes the packaging proof the microphone suite reads (the built app's Info.plist and
signed entitlements) to `.test-runtime/proofs/mac-packaging/`; `npm run solomon:mac-packaging-proof` rewrites it
from an existing build.

Private builds are
self-signed or ad-hoc signed and **not notarized**. Copy the app to `/Applications` (`ditto` keeps the
signature). A copy downloaded or AirDropped to another Mac is quarantined, and macOS says it is "damaged"
or "cannot be opened". Clear the quarantine flag:

```bash
xattr -dr com.apple.quarantine /Applications/Solomon.app
```

Or open it once, then choose **System Settings → Privacy & Security → Open Anyway**.

## Troubleshooting

- **Electron binary missing** (`desktop:run` or setup says Electron failed to install). This happens
  because npm skipped Electron's install script. Setup repairs it automatically. By hand:
  `node node_modules/electron/install.js`. If the bundle is still incomplete:
  `npm run solomon:electron-repair`.
- **install.sh says Ollama's port is held by another Ollama** (Mac). The Ollama app or a manual `ollama serve`
  already owns `:11434`, so Homebrew's capped service (1 model / 1 request, what fits 8 GB) can't start and
  its caps don't apply. Quit the other one (menu-bar llama icon → Quit Ollama, or stop `ollama serve`), then
  `brew services restart ollama`. install.sh prints ✓ for the service only after it has checked that the
  server answering on the port is the service and that it runs with the caps.
- **NOT READY (exit 3):** Ollama isn't installed or running, or the pulls failed. Start Ollama (Ollama
  app, `brew services start ollama`, or `ollama serve`), then `npm run setup -- --models-only`.
- **Port 3001 in use:** `SOLOMON_DESKTOP_PORT=<port> npm run desktop:run`.
- **A model returns HTTP 500 "K cache type q8_0 … does not divide n_embd_head_k":** Homebrew's Ollama service
  (`brew services start ollama`, which `./install.sh` uses) runs `OLLAMA_KV_CACHE_TYPE=q8_0`, and a few models
  cannot load with it — `granite-code:3b` is one, so Solomon no longer picks it. Use `qwen2.5-coder:1.5b`, or run
  Ollama without the quantized cache (`brew services stop ollama`, then `ollama serve`).
- **Microphone denied:** see [First run](#first-run) (dev launch) or
  [docs/SOLOMON_MIC_FIX_RUNBOOK.md](docs/SOLOMON_MIC_FIX_RUNBOOK.md) (packaged app).

Release checklist for maintainers (proofs, packaging, soak):
[docs/onbox/SUPERVISED_SESSION.md](docs/onbox/SUPERVISED_SESSION.md).
