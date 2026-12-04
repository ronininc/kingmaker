# Installing Solomon on any platform

Solomon installs on every common platform. A desktop or server gets the full runtime: models, voice, and every engine, sized to that machine. A phone or tablet gets the Solomon app, which pairs to your home base and runs its own camera and microphone, so heavy reasoning stays on the home base. That split is the device doctrine (operator, 2026-09-25, amended 09-28). Every lane below is built from the same source and the same commit; nothing is forked per OS.

| Platform | What you install | How | Status (2026-10-02) |
|---|---|---|---|
| **macOS** (Apple silicon) | Full Solomon: desktop app, voice, all engines | `npm run package:mac`, then move `Solomon.app` to `/Applications` | **Proven daily driver.** The live `/Applications/Solomon.app` is built from `125b6bdae`, this branch's base. |
| **macOS** (Intel) | Full Solomon | `SOLOMON_MAC_ARCH=x64 npm run package:mac` | Config only; not built or tested |
| **Windows 10/11** (x64) | Full Solomon: NSIS installer, per-user, Start-menu and desktop shortcuts | `npm run package:win` **on a Windows machine** (native addons are built per host) | Config current (`build.win`/`build.nsis`, the Windows CI workflow). **Not built this round**: there was no Windows host here |
| **Linux** (x64: Ubuntu, Debian; others via AppImage) | Full Solomon: desktop app, **or** a headless 24/7 service | `npm run package:linux` → `.deb` + AppImage. Server: `sudo /opt/Solomon/resources/linux/install-server.sh` | **Built and run under systemd in an x86-64 VM** ([proof](LINUX_PROOF_REPORT_2026-10-02.md)). Target: GMKtec EVO-X2 ([guide](LINUX_HEADLESS_SERVER.md), [checklist](EVO_X2_ARRIVAL_CHECKLIST.md)) |
| **Linux** (arm64) | Full Solomon | `SOLOMON_LINUX_ARCH=arm64 npm run package:linux` on an arm64 host | Not built; `build.linux.target` lists x64 only |
| **ChromeOS** | Solomon app (PWA); or full Solomon in the Linux container (`.deb`) | Install the PWA from your home base URL, or `apt install` the `.deb` in Crostini | Not tested |
| **Android: Google Pixel, GrapheneOS, Oppo/ColorOS, Samsung** | Solomon app (PWA), paired to your home base | Open `https://<home-base>.<tailnet>.ts.net` in Chrome (Pixel, Oppo, Samsung) or Vanadium (GrapheneOS) → menu → **Install app** → Settings → Pair (code from the home base) | The installable PWA ships today (`manifest.webmanifest`, 192/512 icons, `sw.js`, `pair.html`). **Not yet installed on a real phone** |
| **iPhone / iPad** | Solomon app (PWA), paired to your home base | Safari → Share → **Add to Home Screen** → Pair | Same as Android; the Apple home-screen metadata is in `app/index.html`. Not tested on a device |

## Why phones get the app, not the full runtime

A full Solomon needs the governed server (Node with DuckDB, LanceDB and sharp), Ollama-served models, and native engines (Blender, Godot, whisper.cpp). Android and iOS can't host that stack. Even where pieces could run, it would contradict the doctrine that heavy work stays on the home base. The phone app is the same console as the desktop, served by your home base over Tailscale. It is installable on every phone browser listed, and pairs once per device (Settings → Home base & devices).

## Not built yet (each is its own piece of work)

- **A store / sideload phone package** (APK for GrapheneOS, F-Droid, Play; iOS App Store). A native wrapper is a WebView pointed at your home base: Capacitor, or a Trusted Web Activity built with Bubblewrap (TWA needs Chrome-style Custom Tabs, so Capacitor is the safer pick for GrapheneOS). It adds store presence and push, not capability. The PWA already installs without it.
- **The Windows installer build** needs a Windows machine or a working Windows CI runner.
- **The macOS-only native runtimes on other OSes:** the wake-word spotter, the guardrails sidecar, and the Goose and knowledge runtimes are macOS PyInstaller or Swift builds today. Linux lists them as absent in `LINUX_BUILD_DISCLOSURE.txt`. Windows bundles them only if staged (the `existsSync` guard in `desktop/run-electron-builder.mjs`). Either way, the features that need them report themselves unavailable.
