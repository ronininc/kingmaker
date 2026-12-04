# Fixing the Microphone (and Full Disk Access) on the operator's Mac — no Apple Developer account

**The problem.** Voice input is dead ("Microphone permission denied"). Every past Solomon install was
ad-hoc signed, so each got a different code identity, and macOS TCC (the privacy permission store)
recorded a separate, orphaned entry for each one. Those stale entries pollute Privacy & Security and
can wedge a fresh grant — the operator saw "I can't add Solomon to my permission set."

**Why it happens.** macOS keys a permission to the app's *designated requirement*, which comes from
its code signature. An ad-hoc signature has no stable identity, so every rebuild looks like a
different app and TCC forgets the grant. Without an Apple Developer account you cannot notarize — but
you do **not** need one to fix this. A stable *self-signed* identity is enough for your own Mac.

**Launched with `npm run desktop:run` from a terminal?** Then this runbook is not the fix. In a dev
launch macOS gives the microphone (and Full Disk Access, Accessibility and Automation) to the **terminal app**
that started Solomon, not to "Solomon". Grant or reset that app instead, e.g.
`tccutil reset Microphone com.apple.Terminal` (iTerm2: `com.googlecode.iterm2`, VS Code:
`com.microsoft.VSCode`), then relaunch. See [SETUP.md](../SETUP.md#first-run). The steps below are for
the packaged `Solomon.app`.

**The fix is three steps, all free.**

## 1. Clear the polluted TCC entries (one time)

```bash
npm run mac:tcc-reset                 # dry run — shows exactly what it will do, changes nothing
npm run mac:tcc-reset -- --apply      # actually reset (per-app, reversible, no sudo)
```

This runs `tccutil reset` for Microphone, Camera, Full Disk Access, Automation (Apple Events),
Accessibility and Screen Recording, scoped to `com.ronin.solomon` (and `com.ronin.solomon.fabrication`)
only. It is safe and reversible: it just makes macOS ask again next launch. After
it runs, open **System Settings → Privacy & Security** and delete any leftover duplicate "Solomon"
rows by hand.

## 2. Give the app a stable identity (one time; idempotent)

```bash
node scripts/solomon-mac-selfsigned-identity.mjs
```

This creates a persistent self-signed code-signing certificate named **"Solomon Local"** in your
login keychain (or reuses it if already present — it never regenerates, because a new key would change
the requirement and make TCC forget again). This is what makes a grant *stick* across rebuilds.

## 3. Build signed with that identity, then grant once

```bash
SOLOMON_SIGNING_IDENTITY="Solomon Local" npm run package:mac
```

The app is built at `desktop/dist/mac-arm64/Solomon.app`. Copy it to `/Applications` with
`ditto desktop/dist/mac-arm64/Solomon.app /Applications/Solomon.app` (ditto keeps the signature).
If you move it to **another Mac** (download, AirDrop), macOS quarantines it and reports it as
"damaged" or "cannot be opened". The build is not notarized. Clear the flag with
`xattr -dr com.apple.quarantine /Applications/Solomon.app`, or open it once and choose System
Settings → Privacy & Security → **Open Anyway**.

Launch the installed app. When macOS asks, grant **Microphone** (and **Full Disk Access** for the iMessage
lane — add the app under Privacy & Security → Full Disk Access). Because the signature is now stable,
the grant persists across every future rebuild signed with the same identity.

Verify it held:

```bash
node scripts/solomon-mac-selfsigned-tcc-proof.mjs
```

## Honest scope

Self-signing is for **your own Mac**. It does not notarize and does not produce a Gatekeeper-clean
bundle you can hand to *other* people's Macs — that still needs a paid Apple Developer ID. For a
single-owner program this is the correct scope, not a limitation to hide.

## If the app still won't take the grant

- Confirm the running app is actually signed with "Solomon Local":
  `codesign -dv --verbose=2 "/Applications/Solomon.app" 2>&1 | grep Authority`
- Make sure you launched the freshly-signed build, not an old copy still in the Dock.
- A full logout/login (or restart) forces macOS to reload the TCC database after a reset.
- The mic works even while Voice output (Kokoro TTS) is fine — output never needed the mic. If only
  *input* is dead, this runbook is the fix; if output is also silent, that is the packaged voice
  runtime, a separate issue.

## What the mic under the orb is telling you

The mic button and the line under it show one of seven states (`app/src/dashboard/voice/voiceStatusView.ts`):

| Shows | Means | What to do |
| --- | --- | --- |
| **Tap to talk** (no strike) | Voice has not been started in this session. | Tap the mic. |
| **Starting…** | Voice is arming. On an 8 GB Mac the first model load can take up to ~2 minutes; the line says so after 8 seconds. | Wait. |
| **Listening** | The wake model is loaded and the stream is open. | Speak. |
| **Muted** (struck) | Privacy mute is on. | Tap the mic or press Unmute. |
| **Mic blocked** (struck) | macOS denied the microphone. The text names the app macOS credits: **Solomon** for the packaged app, the **terminal app** under `npm run desktop:run`. | **Open Microphone settings**, or **Ask again**. **Ask again** runs `tccutil reset Microphone <that app's id>` for you, then you quit and reopen that app. |
| **Voice not installed** (struck) | The local voice runtime (wake listener, whisper-cli, speech model) is not on this Mac. | **Show how to install voice** lists the commands: `npm run provision`, then `npm run solomon:build-voice-runtime`, then restart Solomon. For a packaged app built without voice, rebuild with `npm run package:mac`. |
| **Tap to retry** (struck) | Something else failed, for example speech-to-text did not finish loading. The line gives the reason. | **Try again**. |

The desktop app answers "which piece is missing?" through one IPC call, `solomon:voice:get-runtime-report`, served by `desktop/main.mjs` and built by `buildVoiceRuntimeReport` in `desktop/speech-readiness.mjs`. It covers the wake sidecar, the STT binary and model, VAD, TTS, the speaker model and the packaged runtime. `npm run desktop:run` passes the list of missing items from its preflight to the app in `SOLOMON_VOICE_PREFLIGHT_MISSING`, as labels only.

On first run the microphone blocks **Continue** only when the voice runtime is installed. Once you allow it, voice starts once. That successful start remembers your opt-in, so voice comes back by itself on the next launch.
