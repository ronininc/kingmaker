// MAC-CONTROL INTENT — the general native-macOS planner that layers ON TOP of the comms planner
// (device-action-planner.ts says exactly this: an unrecognised comms intent "falls through to that
// general planner"). It turns "open Notes", "in Finder click New Folder", "open Notes and click New
// Note" into a governed mac_app DeviceAction that the device-action executor runs through
// propose -> confirm -> commit, driven by the ghost-os actuator. Perception (navigate+inspect) is
// benign; any click/press is a committing step that halts at the evidence square.
//
// FAIL CLOSED twice over: an unparseable intent returns recognized:false (never a guessed action), and
// the whole live drive is gated behind SOLOMON_DEVICE_MAC_CONTROL_ENABLED (default OFF) — no ghost
// session opens against the real Mac until the operator flips it on after the supervised smoke test.

import { planDeviceAction, type DeviceAction, type DeviceActionPlan } from './device-action-governance.js';
import { isOperatorChromeApp, operatorChromeDriveEnabled } from './operator-chrome-fence.js';

/** Release switch for the live Mac-control drive. Default OFF, like SOLOMON_DEVICE_DRIVE_ENABLED. */
export function macControlEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED ?? '').trim().toLowerCase() === 'true';
}

// EXTERNAL-BROWSER FENCE. ghost-os drives native Mac apps; it must NEVER open or drive a web browser
// outside Solomon (Chrome/Safari/Firefox/Brave/Arc/Edge/...). The web belongs to Solomon's own in-app
// browser, where egress and login portals are governed. Exact-name match for short/ambiguous names
// (Arc, Edge, Orion) so "Archive Utility" or "Edge Runner" are not swept up; any name carrying
// "browser" or a well-known browser engine word is fenced regardless of prefix/suffix.
const BROWSER_WORD_RX = /\b(?:chrome|chromium|safari|firefox|brave|opera|vivaldi|browser|web\s?kit)\b/i;
const BROWSER_EXACT = new Set(['arc', 'edge', 'microsoft edge', 'orion', 'duckduckgo', 'tor', 'internet', 'the internet', 'the web', 'web']);

/** True when an app name targets an external web browser — which ghost-os is never allowed to drive. */
export function isExternalBrowserApp(name: string | null | undefined): boolean {
  const key = String(name ?? '').trim().toLowerCase().replace(/\.app$/, '').replace(/^the\s+/, '').replace(/\s+/g, ' ');
  if (!key) return false;
  return BROWSER_WORD_RX.test(key) || BROWSER_EXACT.has(key);
}

/** True when a governed action would touch an external browser anywhere (its app or any navigate target). */
export function actionTargetsExternalBrowser(action: Pick<DeviceAction, 'appTarget' | 'steps'>): boolean {
  if (isExternalBrowserApp(action.appTarget)) return true;
  return action.steps.some((step) => step.kind === 'navigate' && (isExternalBrowserApp(step.target) || /^[a-z]+:\/\//i.test(String(step.target ?? ''))));
}

/**
 * THE external-browser fence verdict for a governed action (true = refuse before any session opens). Everywhere
 * except Sol Ghost it is actionTargetsExternalBrowser, unchanged. In Sol Ghost (headless + Hands of Horus,
 * operator-chrome-fence.ts) an action on the operator's own Google Chrome passes HERE and is governed like any Mac
 * app (perception benign, a click/typed draft one commit per yes, Chrome's own refusals at the press); a URL navigate
 * through the hands, or any other browser, is still refused (pages open through the screened opener).
 */
export function externalBrowserRefused(action: Pick<DeviceAction, 'appTarget' | 'steps'>, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!actionTargetsExternalBrowser(action)) return false;
  if (!operatorChromeDriveEnabled(env) || !isOperatorChromeApp(action.appTarget)) return true;
  return action.steps.some((step) => step.kind === 'navigate' && !!step.target && !isOperatorChromeApp(step.target));
}

// Case-insensitive verbs and known app names, but a CASE-SENSITIVE capitalised app name: the old
// pattern carried the /i flag, which made [A-Z] match lowercase too, so "open an issue" parsed app "an".
// A capitalised name may span several capitalised words ("Google Chrome", "Visual Studio Code").
const ci = (word: string): string => [...word].map((c) => (/[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c === ' ' ? '\\s+' : c)).join('');
const APP_VERBS = ['open', 'launch', 'focus', 'go to', 'switch to', 'in', 'on'].map(ci).join('|');
const KNOWN_APPS = ['system settings', 'notes', 'finder', 'messages', 'mail', 'safari', 'calendar', 'reminders', 'terminal', 'preview', 'music', 'photos', 'settings'].map(ci).join('|');
const APP_RX = new RegExp(`\\b(?:${APP_VERBS})\\s+(${KNOWN_APPS}|[A-Z][\\w.&-]*(?:\\s+[A-Z][\\w.&-]*)*)\\b`);
const CLICK_RX = /\b(?:click|press|tap|hit|push|select)\s+(?:the\s+|on\s+)?(?:"([^"]+)"|'([^']+)'|([\w .&-]+?))(?:\s+(?:button|menu|item|tab|link))?\s*(?:\bin\b|\bon\b|$|,|;|\.)/i;

function titleize(app: string): string {
  const known: Record<string, string> = {
    notes: 'Notes', finder: 'Finder', messages: 'Messages', mail: 'Mail', safari: 'Safari',
    calendar: 'Calendar', reminders: 'Reminders', terminal: 'Terminal', preview: 'Preview',
    music: 'Music', photos: 'Photos', settings: 'System Settings', 'system settings': 'System Settings',
  };
  const key = app.trim().toLowerCase();
  return known[key] ?? app.trim();
}

export interface MacControlPlanResult {
  recognized: boolean;
  action?: DeviceAction;
  plan?: DeviceActionPlan;
  reason: string;
}

/**
 * Parse a general Mac-control intent into a governed DeviceAction. Recognises an app to focus and an
 * optional element to click. Perception steps are benign; a click is committing and forces
 * REQUIRES_CONFIRM. Returns recognized:false for anything it cannot parse (fail-closed fall-through).
 */
export function parseMacControlIntent(rawText: string): MacControlPlanResult {
  const text = String(rawText ?? '').trim();
  if (!text) return { recognized: false, reason: 'Empty intent.' };
  // Only treat it as Mac control when it clearly targets a desktop app + a control/perception verb,
  // so it does not swallow comms intents ("text Sarah") the dedicated planner should own.
  const appMatch = text.match(APP_RX);
  const wantsControl = /\b(open|launch|focus|go to|switch to|click|press|tap|hit|push|select|read|inspect|look at|show me)\b/i.test(text);
  if (!appMatch || !wantsControl) {
    return { recognized: false, reason: 'No desktop app + control verb parsed — not a Mac-control intent; falls through.' };
  }
  const app = titleize(appMatch[1]);
  if (!app) return { recognized: false, reason: 'App name empty after parse.' };

  const steps: DeviceAction['steps'] = [
    { kind: 'navigate', describe: `bring ${app} to the front`, target: app },
    { kind: 'read', describe: `inspect the ${app} accessibility tree` },
  ];
  const click = text.match(CLICK_RX);
  const element = click ? (click[1] || click[2] || click[3] || '').trim() : '';
  if (element) {
    steps.push({ kind: 'click', describe: `click "${element}" in ${app}`, target: element });
  }

  const action: DeviceAction = { surface: 'mac_app', appTarget: app, intent: text.slice(0, 400), steps };
  const plan = planDeviceAction(action);
  return {
    recognized: true, action, plan,
    reason: element
      ? `Planned: open ${app}, inspect it, then stop for your yes before clicking "${element}".`
      : `Planned: open ${app} and read it — perception only, nothing commits.`,
  };
}
