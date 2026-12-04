# Sol Ghost

All of Solomon, no Solomon UI. Your Mac's own apps are the screen and your voice drives it. Solomon governs every step, and ghost-os does the clicking.

Sol Ghost has no engines of its own. It runs Solomon's own runtime (same build, same server, same rules) with no window: Solomon's binary used only as Node, and Solomon's own headless launcher (`desktop/headless-server.mjs`). No Electron window, renderer, or GPU process is ever created.

- **The app (`Sol Ghost.app`, built by TSS `npm run package:ghost`) carries that runtime inside itself and needs no Solomon.app.** Download it, open it, and it is all of Solomon: server, voice runtime, guardrails, agent and knowledge runtimes, the browser runtime, the Chrome connector and the engine catalogs, the same set the desktop app bundles. Electron's binary is in it only as the Node runtime. There are no helper apps, so no window can start.
- **A git checkout (`bin/sol-ghost`) has no runtime**, so it borrows the installed Solomon.app's (`SOL_GHOST_SOLOMON_APP`, default `/Applications/Solomon.app`). Inside the app, that variable is ignored.

## Its own data

Sol Ghost keeps its own data folder: `~/Library/Application Support/sol-ghost/runtime` (vault, memory, connectors, `.env`). It never writes the window app's, so the two can never write one data folder at once. The runtime takes a lock on whichever folder it runs (`runtime.lock`), and a second runtime on that folder is refused.

- Sharing the window app's data is an explicit opt-in: `SOL_GHOST_SOLOMON_USERDATA="$HOME/Library/Application Support/solomon-desktop"`. It is still refused while the window runs on that folder.
- The window app (from its next build) refuses to start on a folder a headless Solomon holds. If Sol Ghost is serving port 3001, the window reports it instead of killing it as an orphan.
- Machine-level tool installs (managed Playwright browsers, the DimOS venv, the local SearXNG service, Ollama's models) are shared. They are tools, not governed data.

## Solomon without his clothes

Sol Ghost carries Solomon itself. `solomon/` is the TSS source tree with the UI stripped: the React app, the Electron window shell and the test suites that need them. It's made by one repeatable command:

```bash
node scripts/import-solomon.mjs --from ~/Projects/TSS --ref origin/main
```

- **Repeatable strip.** The script copies TSS at that commit (tracked files only, no history), removes what `solomon-strip.json` lists, and records the commit in `solomon/IMPORTED_FROM.json`. It fails if anything kept still imports a stripped path. Re-run it whenever TSS moves; Ghost keeps every engine fix and never drifts by hand edits.
- **No Solomon.app needed for the engines.** With `solomon/` present, Sol Ghost runs Solomon's server straight from source on this Mac's Node ≥22 ("fork" mode). It uses the headless launcher's own environment and bootstrap code, on Ghost's own data folder.
- **Native runtimes the source doesn't build** (voice binaries and models, guardrails, the knowledge venv) still come from an installed Solomon.app's Resources, or from `SOL_GHOST_RESOURCES`. `SOL_GHOST_RUNTIME=app` forces the old mode.
- **Current import:** TSS `390d1368e`, which is `main` plus the open Ghost fixes #347 ("open my Chrome.") and #349 (the ghost-os 2.2.1 tree parser that makes clicks bind).
- **Measured in fork mode** (scratch data, voice off): ready in 12.7 s, 446 MB across its 3 processes. The extra over app mode is TypeScript compiled on the fly; a one-time build step can remove it.
- **Proven live in fork mode:** ghost-os live (21 Mac tools), rules enforced, "press Seven in Calculator" proposed as YELLOW, `n` cancelled.
- **Not working yet:** an approved click with another app in front came back REFUSED. The drift guard requires the target app to be frontmost, so it has to re-focus inside the approved step. That's being fixed in TSS.

## Measured on this Mac (8 GB M3, 2026-10-07)

| | Solomon window app | Sol Ghost |
|---|---|---|
| UI processes | GPU helper 236 MB + renderer 181 MB (+ main) | none |
| Runtime at idle | server 434 MB (live data, after use) | launcher 16 MB + server 129 MB (fresh data folder) |
| God's Eye boot prewarm | ~670 MB, held ~20 min | skipped; God's Eye starts on first use (in the standalone app; the window app needs a rebuild) |
| Boot to ready | — | 22 s cold, ~5 s warm |

The host's real squeeze is the agent tooling, not Solomon. The Claude desktop VM, Claude Code sessions (each starting its own `ghost mcp`) and Codex filled 8 GB with Solomon off (measured 2026-10-05). Sol Ghost removes Solomon's visual load. It cannot remove theirs.

Proven live, with no window:
- "press Seven in Calculator" → Solomon's grammar planner (no model) → a YELLOW proposal → the event stream pushes it to the console → `y` approves it by id → the tool runs.
- `n` cancels: "Cancelled. Nothing was changed."
- What you say while it is awake is your word: "press Seven in Calculator" spoken becomes the same YELLOW proposal as typed, and a spoken "cancel" cancels it (installed build 5253f40e, 2026-10-07).

## The app

`scripts/build-app.sh --install` builds **Sol Ghost.app** into `~/Applications`. When you open it, it just starts: no window, no Dock icon. The only UI is a menu bar symbol for whether it can hear you:

| Symbol | State |
|---|---|
| moon | asleep, listening only for "Ghost, wake up" |
| ear | awake |
| waveform | hearing you |
| dots | working |
| speaker | talking |
| bubble | waiting for your word |

macOS's own orange microphone dot shows on top of that. Quitting the app stops Solomon, and so does force-quitting or a crash: the daemon's stdin closes and it shuts down (tested: 0 processes left after 2 s).

Approvals in the app are your word, never a menu click: say yes while Sol Ghost is awake (or, with `sol-ghost voice verified`, "yes, go ahead" in your enrolled voice), or type `y` at a `sol-ghost start` terminal.

## Run it

```bash
npm ci --prefix solomon/server      # fork mode: Solomon's server dependencies (once)
./install.sh            # checks Solomon.app, Ollama, ghost-os, sox; links bin/sol-ghost into ~/.local/bin
sol-ghost doctor        # every piece, with the fix for anything missing
sol-ghost start         # this terminal is the owner console; voice starts asleep
```

Sol Ghost and the window app both serve `127.0.0.1:3001`, so run one at a time. Their data never mixes either way (see "Its own data").

| Command | What it does |
|---|---|
| `sol-ghost start [--no-voice] [--quiet] [--port N]` | Runs Solomon headless. Type to it here; `y` approves the waiting action, `n` cancels it. |
| `sol-ghost voice [owner\|verified\|propose]` | Shows or sets what your spoken word can do (default `owner`). Set at a terminal; takes effect at the next start, for the app too. |
| `sol-ghost enroll` | Enrolls your voice for the `verified` mode, typed at a terminal: read 5 short sentences aloud. |
| `sol-ghost enroll --forget` | Deletes your voiceprint and its Keychain key. |
| `sol-ghost say "<text>"` | One turn from any other shell. It can only propose. |
| `sol-ghost mcp` | MCP control surface over stdio, for Claude, Codex or an IDE. It can only propose. |
| `sol-ghost settings` | Opens Solomon's own settings pages in your browser, only when you ask. |
| `sol-ghost status` / `stop` | Up or down, what's waiting, RAM across the process tree. |

## Who can do what (same rules as the window)

At launch Sol Ghost mints the same two per-launch secrets the desktop shell mints: the control nonce and the voice-attestation key. Their presence switches Solomon's principal enforcement on. They live only in Sol Ghost's memory and the server's environment. They are never written to disk or logged.

| Where it comes from | Solomon sees | Can |
|---|---|---|
| Typed at the `sol-ghost start` terminal | `operator_typed` (nonce) | Ask, run your direct commands, approve proposals |
| Your voice while Sol Ghost is awake (default, `owner`) | your word (sent with this console's nonce, `operator_typed`) | Everything typing here can: run commands, say yes, say "confirm <words>" for RED |
| With `sol-ghost voice verified`: your enrolled voice, verified on this utterance | `owner_voice` (solvox2 attestation) | Ask, run your direct commands, approve what you asked for with "yes, go ahead" |
| With `verified`: any other voice, Solomon's own echo, you talking over Solomon, a replayed token, or no voiceprint | `unverified_voice` | Ask and get answers. An action gets "I can only do that for my owner's verified voice." |
| `sol-ghost say`, `sol-ghost mcp`, the browser, any program | `local_process` | Ask and propose; never approve |

The MCP server has **no approve tool**. An agent can never confirm its own proposal.

## Voice

- **Always on, asleep by default.** While asleep, nothing it hears is sent anywhere.
- **Waking:** "Ghost, wake up" (or "hey ghost", or your own Solomon wake word from the spotter file) wakes it.
- **Addressing it by name:** "Ghost, …" wakes it and the name comes off the command, so "Ghost, open my Chrome" works in one breath.
- **Decision log:** `logs/voice.log` records each decision (woke, slept, ignored N characters, barge-in, the command sent). Anything heard while asleep is never written, only its length.
- **Awake:** talk normally with no wake word, until "Ghost, go to sleep" or 2 minutes of quiet.
- **Waking is the gate, not the words.** The wake phrase itself is never sent to Solomon, so "Ghost, wake up" on its own never runs or approves anything. "Ghost, yes go ahead" in one breath sends only "yes go ahead".
- **What your voice can do** (`sol-ghost voice`; `SOL_GHOST_VOICE_AUTHORITY` wins over it):
  - `owner` (default): what Sol Ghost hears while AWAKE is your word, sent with this console's nonce. Waking it is the only gate: anything audible while it is awake (a person, the TV) has that authority, and RED still needs its two challenge words.
  - `verified` (opt-in): only your enrolled voice is your word. See "Verified voice" below.
  - `propose`: speech only proposes (a local program's authority), and approvals are typed.

## Verified voice (opt-in)

For when "anyone audible while it is awake" is too loose. `sol-ghost enroll` (once, typed at a terminal, with Sol Ghost quit) runs Solomon's own guided enrollment (`desktop/owner-voice/*`, used as shipped): you read 5 prompted sentences, each is checked (too short, wrong sentence, Solomon's own voice, a second voice), and the averaged voiceprint is sealed. Then `sol-ghost voice verified` turns it on. In that mode every voice turn carries a solvox2 attestation that Solomon's server re-checks before it counts as you:

- **Per utterance:** the same audio that whisper transcribes is embedded by the bundled CAM++ model, compared with your print (threshold 0.62), and the token is minted for the exact text sent. The server re-checks the key, MAC, age (15 s), the transcript hash, the minimum speech (700 ms), and that the token has never been used.
- **Never you:** another voice (`owner_mismatch`), Solomon's own voice (`self_echo`, against its `say` voice learned at each start), speech captured while Solomon was talking, a re-sent token (`replayed`), or no enrolled print.
- **Say "yes, go ahead", not just "yes".** A bare "yes" is usually under the 700 ms the server requires, and Solomon then answers "I couldn't verify it was your voice". `cancel` always works, from anyone.
- **What a spoken yes can approve:** what you (or the console) asked for. A proposal from `sol-ghost say`, MCP or another program is never voice-approvable, by Solomon's rule; approve those with `y` at the console.
- **Sealed, not stored:** the print is AES-256-GCM sealed with a random key in your login Keychain (item "Sol Ghost Owner Voice"), under `~/Library/Application Support/sol-ghost/owner-voice/`. No audio is ever written: whisper reads the WAV on stdin, the speaker model gets PCM on stdin, and buffers are zero-filled after each utterance. `--forget` zero-fills the file and deletes the Keychain key, so any old backup of the file can't be opened.
- **Honest limit:** the key's trusted reader is `/usr/bin/security`, so a program running as you could ask for it, the same reach it has over the rest of your account. Narrowing that to Sol Ghost's own code signature needs a Developer-ID-signed helper with a Keychain access group.
- **Speech:** replies come from Apple's own `say` voice, headless with nothing resident.
- **Barge-in:** talk over it and it stops (detection is about 300 ms). It never fires in the first 700 ms of a reply. The echo level is learned only once `say` is actually audible, because `say` starts silent and learning from that silence used to cut its own voice off. `SOL_GHOST_BARGE=0` turns it off.
- **Listening:** mic via `sox` (or ffmpeg), endpointing in-process, then the app's bundled whisper.cpp per utterance. Nothing stays resident between utterances.
- **Overrides:** `SOL_GHOST_WAKE_PHRASES="ghost wake up,hey ghost"` and `SOL_GHOST_SAY_VOICE` change the wake phrases and the voice.

## Chrome connector

Sol Ghost sets up the Solomon Chrome connector with the window app's own code (`desktop/chrome-connector-setup.mjs` + `chrome-extension-update.mjs`, imported from the bundle):

- **Talks to the server, not a window.** The extension's native host calls Solomon's server on `127.0.0.1:3001`, so keep Sol Ghost on port 3001.
- **Setup:** `sol-ghost chrome` (or `./install.sh --yes`) writes the native-messaging host and a "Solomon Chrome Connector" folder on your Desktop.
- **One step only you can do:** in Chrome, open `chrome://extensions`, turn on Developer mode, choose Load unpacked, and pick that folder. Chrome doesn't let a program add an unpacked extension.
- **Updates:** every start keeps the loaded copy current, as the window app does.

## God's Eye

God's Eye stays installed and is driven in the browser. Only its boot warm-up is skipped (`SOLOMON_GODS_EYE_PREWARM=0`), because on 8 GB it holds about 670 MB for about 20 minutes at every boot. It starts on first use instead. That switch (TSS `18bf05127`) is in the standalone app built by `package:ghost`. A checkout borrowing Solomon.app gets it at that app's next rebuild. `SOL_GHOST_GODS_EYE=0` turns God's Eye off entirely.

## Evidence, as Mac windows

When a turn produces something (an image, a video, a page), Sol Ghost opens it with your Mac's own apps: Preview, QuickTime or your browser. Only Solomon's own output is ever opened, meaning files in its `generated-media` / `evidence-screenshots` / `artifacts` folders, or pages on its own loopback port. Links that merely appear in an answer are never opened. `SOL_GHOST_OPEN_EVIDENCE=0` turns this off.

## What drives what

1. **Apps macOS can see through accessibility** (most Mac apps, Finder, Notes, Mail, Calculator, Chrome's own UI): ghost-os, through Solomon's mac provider. Reading is free. Every committing step stops for a yes.
2. **Scriptable programs** (Blender, Godot, FreeCAD, ffmpeg, ComfyUI, anything added with CLI-Anything or a self-built skill): Solomon's own engines drive them through their CLI or Python API. This is more deterministic than clicking. Blender draws its own UI, so the accessibility tree sees almost nothing inside it.
3. **Pixel-only surfaces** (a 3D viewport, a game, canvas web apps): these need ghost-os vision grounding (ShowUI-2B, about 3 GB). That's off on 8 GB and turns on with more RAM.

## Known gaps (v0.1, honest)

- **Standalone, private build.** `npm run package:ghost` (TSS) builds the app with Solomon's runtime inside. It is about 4 GB, mostly the knowledge runtime (2 GB) and the voice runtime (1 GB). It's signed with the local "Solomon Local" identity and isn't notarized, so another Mac needs "Open Anyway" once.
- **System software it doesn't bundle,** the same as the desktop: Ollama (local reasoning; Sol Ghost starts an installed `ollama serve` when none is running), ghost-os, and sox. Blender, Godot and Chrome are found where they're installed.
- **The window app's first-run installer and knowledge-library offer are pop-ups in its window,** so they don't run headless. The runtime still reports what's missing.
- **"open my Chrome." failed live.** Two causes, both fixed. The "Ghost" prefix wasn't stripped (fixed here). The real app directory scores "my Chrome." 0.63, below its 0.75 bar. That one is fixed in TSS `18bf05127` (real-folder case M10a3: 22/23 → 23/23), which the standalone app built by `package:ghost` carries.

- **Clicks don't bind in the installed build.** ghost-os 2.2.1 returns its app tree as `{"data":{"content":"…[button] Seven…"}}`, which Solomon's ghost parser did not read, so every click came back as "more than one match" with nothing clicked. Fixed in TSS (ronininc/TSS#349, with #345 for opening closed apps). Built as Solomon.app 58519ad5 in `~/solomon-integrate-wt/desktop/dist/mac-arm64/`, not installed yet.
- **Opening a closed app fails in the installed build.** ghost-os only focuses running apps, and the composite backend treated that as final. Fixed in TSS#345 (merged); in build 58519ad5, not installed yet.
- **The ledger calls spoken turns typed.** Solomon records them as `operator_typed` because Sol Ghost sends them with the console's nonce. An honest "spoken at the Sol Ghost console" principal needs a Solomon change.
- **Mic capture is not live-tested here.** The first `sol-ghost start` in Terminal triggers macOS's microphone prompt for Terminal.
- **The verified mode is proven on synthetic voices, not yet on your own.** The end-to-end proof (`npm run proof:owner-voice`) uses `say` voices as stand-ins for people; your first live run is `sol-ghost enroll`.
- **Solomon's own Kokoro voice** isn't wired yet; `say` is the 0-MB default. Kokoro can be added when RAM allows.
- **The wake detector** runs whisper on every speech segment while asleep. The bundled KWS spotter would make sleep near-zero CPU.
