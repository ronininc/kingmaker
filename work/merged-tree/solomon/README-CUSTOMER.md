# Solomon Product Guide

## What Solomon Does

Solomon is a governed decision system that runs on your own computer.

It can:
- answer and act using local models on this machine
- research on the public web, read-only and audited (on by default, can be turned off)
- connect to outside services after they are checked
- ask you before any risky action runs

## Installing

The full install guide is **[SETUP.md](SETUP.md)**. In short:

- **You need Node.js 22.13 or newer** (the Node.js 24 LTS is recommended) and **Ollama** (the local brain).
- **macOS / Linux:** in the Solomon folder run `./install.sh`. On a brand-new Mac it waits for the Xcode tools,
  offers to install Homebrew (its installer asks for your Mac password), and asks once to install voice (default Yes).
  At the end it offers to launch Solomon. Later, start it from any terminal with `./solomon` (or `npm run desktop:run`).
  If the last lines say `VOICE NOT INSTALLED`, run `./install.sh --voice`.
- **Windows:** install the prerequisites (`winget install OpenJS.NodeJS.LTS`, `winget install Ollama.Ollama`),
  then either run `npm run setup` and `npm run desktop:run`, or use the double-click launcher below.

### Windows double-click launcher

1. Double-click [LAUNCH-SOLOMON-FIRST-RUN.bat](LAUNCH-SOLOMON-FIRST-RUN.bat). The first time, it runs
   [Solomon-Setup.bat](Solomon-Setup.bat), which installs dependencies, builds the console, creates
   `server\.env` from `server\.env.example` and seeds the database. Then it starts Solomon.
2. After that, start Solomon with [START-SOLOMON.bat](START-SOLOMON.bat) and stop it with
   [STOP-SOLOMON.bat](STOP-SOLOMON.bat).
3. Your browser opens the dashboard at <http://localhost:4000>. Click **Start Solomon**, wait for
   Backend, Console and Health to turn green, then click **Open App** (the operator console at
   <http://localhost:3001>).

This launcher does not download a local model. Pull one yourself: `ollama pull qwen3:0.6b`.
If Windows SmartScreen blocks a `.bat` file, click **More info → Run anyway**.

## First Run

The desktop app walks you through:

1. **Install**: Solomon checks its local brain first (Ollama running and the chat model `qwen3:0.6b` installed).
   If something is missing it says what, with **Download** / **Check Again** buttons and the steps to start Ollama.
   It then sets up this device. It **creates your owner account automatically**: the
   local ROOT account, with no password on this computer. Its email is `SOLOMON_PRIMARY_OWNER_EMAIL` if
   that was set before the first launch, otherwise `owner@solomon.local`.
2. **Terms**: read and accept the terms.
3. **Configure Solomon**: the "Get Solomon Ready" screen. Grant the **microphone** (required), plus
   the recommended **Full Disk Access** and **Accessibility** on a Mac. Optionally set up accounts
   and outside connectors, or choose **Stay In Safe Local Mode**.
4. **Ready**: the normal operator workspace.

First run also tells you that **web research is on**: the text of factual questions goes to public
sources (Wikipedia, Bing, DuckDuckGo, Marginalia, Mojeek, Google News) to ground and cite answers. Turn
it off in **Settings → Connectors**, or set `SOLOMON_INTERNET_ACCESS=0` in Solomon's runtime `.env`.

## Licence And Safety Posture

On your own computer Solomon runs in **sovereign local-owner** mode:

- The licence is active locally (`sovereign-local-owner`). No activation token is needed.
- You, at this computer, are signed in as the owner (ROOT) with no password prompt. Requests relayed
  from another device (a tunnel or another machine) are never treated as you at the desk.
- High-risk actions are **allowed but never automatic**. Each one is proposed, you confirm it, and it
  is audited.
- To require a password even on this computer, set `SOLOMON_REQUIRE_LOGIN=1`.

## Connecting Your First Service

In **Set up accounts** or **Settings → Connectors** you can start with a service name, endpoint, model
and short description, or paste a key. Solomon will:

1. recognize the service if it can
2. build a draft (a pasted key first shows as "config-hold": recognized, not yet live)
3. show what is missing
4. test the connector
5. activate it only after the checks pass

If a connector is incomplete or blocked, Solomon keeps running on local models.

## Where Your Data Lives

- **Desktop app:** in Solomon's app-data folder, `solomon-desktop/runtime`. That is
  `~/Library/Application Support/solomon-desktop/runtime` on macOS, `~/.config/solomon-desktop/runtime`
  on Linux and `%APPDATA%\solomon-desktop\runtime` on Windows. Settings are in `runtime/.env` there.
- **Windows launcher:** in the Solomon folder under `server\data`; settings are in `server\.env`.
- **Encryption keys** for saved logins: `~/.solomon-secure/keys` (Windows:
  `%LOCALAPPDATA%\SolomonSecure\keys`). **Back this folder up.** Without it, saved logins cannot be recovered.

## Resetting To A Clean State

- **Desktop app:** quit Solomon and move the `runtime` folder above aside (don't delete it until you know
  you won't need it). The next launch starts first run again and creates a new owner account.
- **Windows launcher:** from the Solomon folder run `npm --prefix server run first-run:prep`. This resets
  the launcher's runtime config to safe local defaults, execution mode to `standard`, and first-run
  state back to the install screen.

## Support

Contact your Ronin Inc. representative for operator access, licensing questions and controlled
external validation.
