# Solomon fresh-device agent prompt

Paste the entire prompt below into Codex, Claude Code, or another terminal-capable local coding agent on the new computer. Start the agent in the parent folder where Solomon should be installed. The GitHub account on that computer must be authorized for the private `ronininc/TSS` repository.

```text
Install, configure, and validate Solomon completely on this new device from the private repository https://github.com/ronininc/TSS.git. This is a fresh-device installation, not a development-only checkout.

Authority and safety:
- You may install the documented Solomon dependencies and run Solomon's official bootstrap, build, provisioning, and focused validation commands.
- Keep the repository and every release artifact private. Never change repository visibility.
- Never ask me to paste an API key, token, password, recovery phrase, or vault export into chat, source code, a shell command, shell history, a log, or Git. Provider secrets go only into Solomon's protected credential handoff or Settings → Providers/Connectors.
- Do not delete an existing Solomon profile, device identity, encrypted vault, knowledge corpus, model store, or user file. If any exist, stop and inventory them before choosing fresh install, migration, or recovery.
- A SKIP is not a PASS. Never claim physical microphone, camera, GPU, CRM, internet, or multi-node proof without actually exercising it on this device.

Installation:
1. Inspect and report the operating system/version, CPU architecture, RAM, free disk, Git, Node.js, package manager, developer tools, microphone/camera availability, Ollama, Blender, Godot, and any existing Solomon installation. Read README.md, SETUP.md, AGENTS.md, docs/SOLOMON_KEYS_TO_SET.md, and this file before changing the device.
2. Require an authenticated GitHub session with access to ronininc/TSS. Clone the private repository if absent. If present, verify its remote, preserve all local changes, fetch safely, and install from the approved current main branch. Record the exact commit.
3. Obey Solomon's disk preflight. Do not bypass it or delete user data. If space is insufficient, report the exact shortfall and stop.
4. On supported macOS/Linux devices run `./install.sh --full`. The provisioner must select device-appropriate model sizes while installing the managed voice runtime, browser runtime, local models, embeddings, NeMo, DIMOS where supported, and CLI-Anything/CLI-Hub. On Windows follow SETUP.md's native Windows path; do not run install.sh through Git Bash.
5. Do not install Solomon's managed models as unrelated personal Ollama assets. Confirm the model directory is Solomon's managed runtime directory. Confirm CLI-Anything can be called only through Solomon's ROOT-authorized audited bridge and has full downstream CLI-Hub control after that gate.
6. Run `npm run desktop:run:preflight`. Resolve genuine installer failures using documented scripts, then launch the installed application with `./solomon` or the platform package. Do not substitute an uninstalled dev server for installed-product validation.

First-time configuration with the operator present:
7. Create or confirm this device's Solomon identity and first-run owner. Do not copy another person's device identity. Ask the operator whether this device should start with a new empty vault or import an encrypted Solomon vault backup; never silently copy credentials.
8. Complete the in-app install, terms, permissions, and onboarding screens. Grant only the microphone, camera, screen, accessibility, files, and local-network permissions that the operator approves. Record denied permissions as limitations rather than weakening the checks.
9. Open Solomon's credential library. For every desired provider, open the official provider sign-in/key page, let the operator create the smallest-scope credential, and have the operator paste it directly into Solomon's protected handoff. Test, label, and assign each credential to its intended engine. Never expose secret values in the report.
10. If CRM docking is desired, use Solomon's CRM-agnostic connector flow. For Ronin CRM, issue the Solomon token in Ronin CRM → Connections → Solomon & Kingmaker, then transfer it through Solomon's protected handoff. Prove scoped read access, denial of an unauthorized action, provenance, and the optional assistant-context/shared-memory contract if that CRM implements it. Do not claim that CRM MCP access proves assistant-memory augmentation.

Required validation:
11. Verify the installed app's `/api/health`, Machine evidence board, top Engine Bar, device-control placement, local model response, typed governed turn, session/history persistence, upload catalog, credential-vault boundary, CLI-Anything status/search, and offline restart.
12. With the operator observing, perform one physical voice turn: say the configured wake phrase without clicking, speak a request, confirm transcription, governed answer, spoken output, mute, stop/stand-down, and barge-in. Record OS permission state and evidence receipt. Do not attest on the operator's behalf.
13. Exercise a simple-to-complex acceptance ladder: typed local question; local-file evidence question; approved internet research with retained sources; God’s Eye evidence display; CodeGen build/test; Blender/Godot or fabrication workflow if installed; CRM read if configured; backup/restore qualification; restart and recovery. Any unavailable hardware or account stays explicitly BLOCKED.
14. Run focused repository proofs, not the flaky aggregate suite: `npm run test:engine-installation`, `npm run solomon:engine-tandem-concert-proof`, `npm run solomon:flagship-functional-closure-proof`, `npm run solomon:chained-e2e-proof`, the Machine board lock at `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/machine-board-lock/run.ts`, and `npm run solomon:smoke:packaged` when a current package exists. Also run the focused voice, vault, CRM, recovery, node, NeMo, and CLI-Anything checks applicable to the installed device.
15. Reboot or fully stop/start the installed app, then confirm the same device identity, permissions, selected managed models, vault availability, CRM configuration, and audit history return without re-entering secrets.

Final report:
16. Save a local first-install report that contains: device facts; exact source commit; package identity/signing state; every command; PASS/FAIL/SKIP/BLOCKED results; installed capability packs and versions; model/runtime locations; permissions; configured providers by name only; CRM docking state; backup/restore result; artifact and receipt paths; remaining manual steps; and the exact next command.
17. Say `READY FOR YORDI VALIDATION` only if installation and non-hardware proofs pass and the remaining operator-observed checks are listed. Say `DEVICE ACCEPTED` only after the operator personally observes and confirms the physical voice/permission and intended live-integration checks. Otherwise say `NOT READY` or `BLOCKED` with the exact cause.
```

For Yordi's laptop, the operator should have these available before starting:

- the laptop charger and administrator password;
- an authorized GitHub login for the private repository;
- at least the free disk space required by `SETUP.md` and the installer preflight;
- access to the provider accounts that will be connected;
- the encrypted vault backup and its separate recovery material only if this device should inherit an existing vault;
- access to Ronin CRM if Ronin docking will be validated;
- time to approve OS permissions and personally perform the microphone validation.
