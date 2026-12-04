// WHATSAPP, THE OPERATOR'S OWN APP (operator 2026-10-07): "send Yordan Ospina <message>" should "report back after
// driving my WhatsApp messages just like Siri does, but with its own voice and runtime". Sol Ghost drives apps by
// device control, never their makers' APIs: this is the WhatsApp app on this Mac, driven through the selected hands
// (ghost-os, or Peekaboo under SOLOMON_MAC_HANDS=peekaboo — mac-hands.ts).
//
// The send is ONE governed device action, run only after the operator's spoken yes to the read-back
// (voice-device-lane.ts): search the chat → open it → type the message (a draft) → press send. It counts as sent
// only when the message text is newly visible in the chat afterwards (verifyText); otherwise it is reported as
// unconfirmed, never "sent".
//
// Two traps found live: the App Store build is the wrapped iPhone/iPad app (Wrapper/WhatsApp.app), and its display
// name carries an invisible LEFT-TO-RIGHT MARK ("‎WhatsApp"), so `open -a WhatsApp` and name lookups fail. It
// is found by path and opened by path; the running process name is read back from System Events by bundle id.

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DeviceAction } from './device-action-governance.js';
import type { GhostSessionFactory } from './ghost-control-actuator.js';
import { macHandsLabel, runMacHandsAction, type MacHandsRunner } from './mac-hands.js';

export const WHATSAPP_BUNDLE_ID = 'net.whatsapp.WhatsApp';

/** The labels ghost-os resolves in the WhatsApp app (accessibility titles). */
export const WHATSAPP_SEARCH_LABEL = 'Search';
export const WHATSAPP_COMPOSER_LABEL = 'Message';

export interface WhatsappDesktopApp {
  /** The .app bundle on disk. */
  path: string;
}

type Fs = { exists: (p: string) => boolean; list: (p: string) => string[]; isExecutableFile: (p: string) => boolean };
const realFs: Fs = {
  exists: existsSync,
  list: (p) => { try { return readdirSync(p); } catch { return []; } },
  isExecutableFile: (p) => { try { const s = statSync(p); return s.isFile() && (s.mode & 0o111) !== 0; } catch { return false; } },
};

/** Does this bundle actually carry its program? An App Store install that was offloaded or interrupted leaves a
 *  208 KB shell (live 2026-10-07: "The application cannot be opened because its executable is missing"). */
function hasExecutable(app: string, fs: Fs): boolean {
  const macos = join(app, 'Contents', 'MacOS');
  if (fs.list(macos).some((f) => fs.isExecutableFile(join(macos, f)))) return true;
  const wrapper = join(app, 'Wrapper');
  for (const inner of fs.list(wrapper).filter((f) => f.endsWith('.app'))) {
    const dir = join(wrapper, inner);
    if (fs.list(dir).some((f) => !f.includes('.') && fs.isExecutableFile(join(dir, f)))) return true;
  }
  return false;
}

/** The WhatsApp app installed on this Mac, or null (not installed, or an empty shell). Pure given `fs`. */
export function findWhatsappDesktop(fs: Fs = realFs, home: string = homedir()): WhatsappDesktopApp | null {
  for (const path of ['/Applications/WhatsApp.app', join(home, 'Applications', 'WhatsApp.app')]) {
    if (fs.exists(path) && hasExecutable(path, fs)) return { path };
  }
  return null;
}

const run = (file: string, args: string[], timeout = 15_000) => new Promise<string>((resolve, reject) => {
  execFile(file, args, { timeout }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
});

/** Open the app by path (its name has an invisible mark), and return the process name ghost-os must address. */
export async function launchWhatsappDesktop(app: WhatsappDesktopApp, exec = run): Promise<string> {
  await exec('/usr/bin/open', [app.path]);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const name = (await exec('/usr/bin/osascript', ['-e', `tell application "System Events" to get name of first process whose bundle identifier is "${WHATSAPP_BUNDLE_ID}"`], 5_000)).trim();
      if (name) return name;
    } catch { /* still launching */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('WhatsApp did not start');
}

/** The send as one governed device action: everything up to the send is a draft; the send is the commit. */
export function buildWhatsappDesktopSend(appName: string, chatTitle: string, message: string): DeviceAction {
  return {
    surface: 'mac_app',
    appTarget: appName,
    intent: `Send a WhatsApp to ${chatTitle}`,
    steps: [
      { kind: 'type_draft', target: WHATSAPP_SEARCH_LABEL, text: chatTitle, describe: `Search WhatsApp for ${chatTitle}` },
      { kind: 'click', target: chatTitle, describe: `Open the chat with ${chatTitle}` },
      { kind: 'type_draft', target: WHATSAPP_COMPOSER_LABEL, text: message, describe: 'Type the message' },
      { kind: 'send', describe: `Send it to ${chatTitle}`, verifyText: message },
    ],
  };
}

/**
 * Send through the app, after the operator's spoken yes to the read-back. The executor lets one confirmation unlock
 * exactly one committing step, so this runs its documented two-part resume: part one types the search, opens the
 * chat (the one committing click the yes names first) and drafts the message, then stops at the send; part two
 * presses send. Both are the action the operator heard and said yes to, word for word. It counts as sent only when
 * the message is newly seen in the chat (the send step's verifyText); anything else is reported, never "sent".
 */
export async function sendThroughWhatsappApp(
  input: { chatTitle: string; message: string },
  deps: { find?: () => WhatsappDesktopApp | null; launch?: (app: WhatsappDesktopApp) => Promise<string>; runGhost?: MacHandsRunner; sessionFactory?: GhostSessionFactory } = {},
): Promise<{ applied: boolean; reason: string }> {
  // The selected hands (ghost-os, or Peekaboo under SOLOMON_MAC_HANDS=peekaboo) through the one governed seam.
  const runHands = deps.runGhost ?? runMacHandsAction;
  const app = (deps.find ?? findWhatsappDesktop)();
  if (!app) return { applied: false, reason: 'WhatsApp is not installed on this Mac' };
  const appName = await (deps.launch ?? launchWhatsappDesktop)(app);
  const action = buildWhatsappDesktopSend(appName, input.chatTitle, input.message);
  const openStep = action.steps.findIndex((s) => s.kind === 'click');
  const sendStep = action.steps.findIndex((s) => s.kind === 'send');
  const first = await runHands(action, { confirmed: true, confirmStepIndex: openStep }, deps.sessionFactory);
  if (!first.ghostAvailable) return { applied: false, reason: `${macHandsLabel()} is not reachable (Accessibility permission?)` };
  if (first.phase !== 'AWAITING_CONFIRM' || first.pendingStep !== sendStep) {
    const why = `${first.reason ?? ''} ${first.narration ?? ''}`.trim();
    return { applied: false, reason: /not found|no element|could not find|no match/i.test(why) ? `no chat titled "${input.chatTitle}"` : `stopped before sending (${first.phase}): ${why || 'unknown'}` };
  }
  const second = await runHands(action, { confirmed: true, resumeFrom: sendStep, confirmStepIndex: sendStep }, deps.sessionFactory);
  if (second.phase === 'COMPLETED' && /^verified:/i.test(second.appliedDetail ?? '')) return { applied: true, reason: second.appliedDetail ?? 'verified' };
  if (second.phase === 'COMPLETED') return { applied: false, reason: `SEND_UNVERIFIED: ${second.appliedDetail ?? ''}` };
  return { applied: false, reason: `the send did not complete (${second.phase}): ${second.reason ?? second.narration ?? ''}` };
}
