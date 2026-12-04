// Dev-launch TCC attribution (M8).
//
// When the desktop app is started from a terminal (`npm run desktop:run`, an unpackaged Electron),
// macOS credits Microphone / Accessibility / Full Disk Access to the TERMINAL APP that launched it,
// not to Solomon. The first-run permission screen names that app so the operator looks for the right
// row in System Settings, and gives the reset command when the app's bundle id is known.
//
// Only a display name and a bundle id ever leave this module; the rest of the environment never
// crosses IPC. A packaged build (app.isPackaged) and non-macOS platforms get null: nothing new shows.

/** Known terminal bundle ids → display names. */
const BUNDLE_NAMES = {
  'com.apple.Terminal': 'Terminal',
  'com.googlecode.iterm2': 'iTerm',
  'com.microsoft.VSCode': 'Visual Studio Code',
  'dev.warp.Warp-Stable': 'Warp',
  'com.mitchellh.ghostty': 'Ghostty',
};

/** TERM_PROGRAM values → display names. */
const TERM_PROGRAM_NAMES = {
  Apple_Terminal: 'Terminal',
  'iTerm.app': 'iTerm',
  vscode: 'Visual Studio Code',
  WarpTerminal: 'Warp',
  ghostty: 'Ghostty',
};

export const UNKNOWN_TERMINAL_NAME = 'your terminal app';

// A bundle id is reverse-DNS: letters, digits, dots and hyphens. Anything else is not echoed.
const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/;

/**
 * The terminal app that owns the TCC grants for this launch, or null when there is nothing to say.
 * @param {{ packaged: boolean, platform: string, env: Record<string, string | undefined> }} input
 * @returns {{ terminalName: string, bundleId: string | null } | null}
 */
export function devLaunchTccAttribution({ packaged, platform, env }) {
  if (packaged || platform !== 'darwin') return null;
  const rawBundle = String(env?.__CFBundleIdentifier ?? '').trim();
  const bundleId = BUNDLE_ID_RE.test(rawBundle) ? rawBundle : null;
  const termProgram = String(env?.TERM_PROGRAM ?? '').trim();
  let terminalName = UNKNOWN_TERMINAL_NAME;
  if (bundleId) {
    // The bundle id is the app macOS actually credits. An unknown one (e.g. an editor that also sets
    // TERM_PROGRAM=vscode) is not guessed from TERM_PROGRAM.
    terminalName = Object.hasOwn(BUNDLE_NAMES, bundleId) ? BUNDLE_NAMES[bundleId] : UNKNOWN_TERMINAL_NAME;
  } else if (Object.hasOwn(TERM_PROGRAM_NAMES, termProgram)) {
    terminalName = TERM_PROGRAM_NAMES[termProgram];
  }
  return { terminalName, bundleId };
}

// ── Microphone DENIED guidance + reset (fresh-install UX) ─────────────────────────────────────────
// When macOS has DENIED the microphone, the fix text must name the app macOS actually shows in
// System Settings: "Solomon" for a packaged build, the TERMINAL app for `npm run desktop:run`.
// The reset command is offered only for a bundle id that passed BUNDLE_ID_RE.

export const PACKAGED_APP_NAME = 'Solomon';
export const MIC_SETTINGS_PATH = 'System Settings → Privacy & Security → Microphone';

/**
 * Who owns the microphone grant for this launch.
 * @param {{ packaged: boolean, platform: string, env: Record<string, string | undefined>, appId?: string }} input
 * @returns {{ appName: string, bundleId: string | null, devLaunch: boolean } | null}
 */
export function micPermissionOwner({ packaged, platform, env, appId = 'com.ronin.solomon' }) {
  if (platform !== 'darwin') return null;
  if (packaged) return { appName: PACKAGED_APP_NAME, bundleId: BUNDLE_ID_RE.test(String(appId)) ? String(appId) : null, devLaunch: false };
  const dev = devLaunchTccAttribution({ packaged: false, platform, env });
  return { appName: dev?.terminalName ?? UNKNOWN_TERMINAL_NAME, bundleId: dev?.bundleId ?? null, devLaunch: true };
}

/** The tccutil command that resets the Microphone decision for `bundleId`, or null. */
export function micResetCommand(bundleId) {
  return typeof bundleId === 'string' && BUNDLE_ID_RE.test(bundleId) ? `tccutil reset Microphone ${bundleId}` : null;
}

/**
 * The operator-facing DENIED text for this launch.
 * @param {{ appName: string, bundleId: string | null, devLaunch: boolean } | null} owner
 * @returns {{ appName: string, text: string, resetCommand: string | null, canResetFromApp: boolean, afterReset: string }}
 */
export function micDeniedGuidance(owner) {
  if (!owner) {
    return {
      appName: PACKAGED_APP_NAME,
      text: 'The microphone is blocked for Solomon. Allow it in your system privacy settings, then reopen Solomon.',
      resetCommand: null,
      canResetFromApp: false,
      afterReset: '',
    };
  }
  const resetCommand = micResetCommand(owner.bundleId);
  const app = owner.appName;
  if (!owner.devLaunch) {
    return {
      appName: app,
      text: `The microphone is blocked for ${app}. Turn on ${app} in ${MIC_SETTINGS_PATH}, then reopen ${app}.`,
      resetCommand,
      canResetFromApp: resetCommand !== null,
      afterReset: `Reset done. Quit and reopen ${app}, then tap the mic — macOS will ask again.`,
    };
  }
  const named = app === UNKNOWN_TERMINAL_NAME ? 'your terminal app' : app;
  return {
    appName: named,
    text: `The microphone is blocked for ${named}. Solomon was started from ${named} (npm run desktop:run), so macOS asks on its behalf. `
      + `Turn on ${named} in ${MIC_SETTINGS_PATH}`
      + (resetCommand ? `, or reset it with: ${resetCommand} — ` : ' — ')
      + `then quit ${named} completely, reopen it and run npm run desktop:run again.`,
    resetCommand,
    canResetFromApp: resetCommand !== null,
    afterReset: `Reset done. Quit ${named} completely, reopen it, run npm run desktop:run again and tap the mic — macOS will ask again.`,
  };
}

/**
 * What the main process may run to reset the Microphone decision on an explicit operator click.
 * Never a shell string: an argv for /usr/bin/tccutil, and only for a validated bundle id.
 */
export function micResetPlan(owner) {
  const guidance = micDeniedGuidance(owner);
  if (!owner || !guidance.resetCommand || !owner.bundleId) {
    return {
      canReset: false,
      argv: null,
      manual: owner?.devLaunch
        ? `Solomon cannot tell which terminal app launched it, so it cannot reset the permission for you. In ${MIC_SETTINGS_PATH}, turn on the terminal app you used.`
        : `Open ${MIC_SETTINGS_PATH} and turn on Solomon.`,
    };
  }
  return { canReset: true, argv: ['/usr/bin/tccutil', ['reset', 'Microphone', owner.bundleId]], manual: guidance.text, afterReset: guidance.afterReset };
}
