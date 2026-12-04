import { runNpmOrExit } from './lib/npm-command.mjs';

// Host-aware package dispatch. `npm run package` must never hardwire the Windows
// lane on every host — a Mac would attempt an NSIS/Windows build it cannot produce.
// Mirror the platform branch in desktop/run-platform-package-test.mjs: darwin →
// package:mac, win32 → package:win, linux → package:linux. The explicit lanes stay
// available for CI runners that target a specific platform (run-electron-builder
// refuses cross-OS targets). npm is spawned portably (npm.cmd on Windows).

const PACKAGE_SCRIPT_FOR_HOST = { darwin: 'package:mac', win32: 'package:win', linux: 'package:linux' };

function packageScriptForHost(platform = process.platform) {
  return PACKAGE_SCRIPT_FOR_HOST[platform] ?? null;
}

const script = packageScriptForHost();
if (!script) {
  console.error(`PACKAGE_UNSUPPORTED_HOST:${process.platform} — Solomon packages on macOS (package:mac), Windows (package:win) and Linux (package:linux).`);
  process.exit(1);
}
runNpmOrExit(['run', script]);
