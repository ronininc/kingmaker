// OPERATOR CHROME FENCE — the external-browser fence, as it applies to Sol Ghost (operator 2026-10-07: "it's literally
// able to drive chrome via the mac"). The window app's rule is unchanged: Solomon never drives an outside browser and
// the web opens in its own in-app browser. HEADLESS with Hands of Horus as the hands there is no in-app browser, and
// the operator's own signed-in Google Chrome is the screen:
//  - opening a (screened) page and reading it are BENIGN: no approval (voice-device-lane operatorChromeTurn,
//    chrome-by-hands.ts);
//  - a click or typed text in Chrome is a COMMITTING step: proposed, then ONE owner yes for ONE commit, through the
//    same device-action executor (and, in the control surface, the broker's YELLOW tier) as any Mac app;
//  - every existing fence still applies on top: the money/credential label fence (re-checked on the resolved
//    control), never a secure field, never a password manager; and Chrome's own: never on a page that shows a
//    password field, never on a chrome:// settings or password-manager page, never into the address bar (pages
//    open through the screened opener), never on the browser's own controls (extensions, profile, menus), and never
//    a key chord, menu or window action (they can close or change his other tabs).
// Only Google Chrome is opened up; Safari, Firefox, Arc … stay fenced everywhere.
import { headlessRuntime } from './headless-owner-console.js';
import { macHands } from './peekaboo-hands-client.js';
import type { MacNode } from './control-surface/providers/mac/backend.js';

/** Sol Ghost: headless with Hands of Horus. SOLOMON_CHROME_BY_HANDS=0 keeps Chrome fenced. */
export function operatorChromeDriveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (String(env.SOLOMON_CHROME_BY_HANDS ?? '').trim() === '0') return false;
  return headlessRuntime(env) && macHands(env) === 'peekaboo';
}

/** The operator's Google Chrome by name ("Google Chrome", "Chrome", "chrome.app"). */
export function isOperatorChromeApp(name: string | null | undefined): boolean {
  const key = String(name ?? '').trim().toLowerCase().replace(/\.app$/, '').replace(/^the\s+|^my\s+/, '').replace(/\s+/g, ' ');
  return key === 'google chrome' || key === 'chrome';
}

export type ChromeDriveKind = 'click' | 'type' | 'hotkey' | 'window' | 'menu';

const BROWSER_UI_LABEL = /^(?:extensions?|tab search|bookmark this tab|view site information|new tab|close|reload this page|side panel|open gemini.*|ask gemini|chrome|customize and control google chrome|.*\(your chrome\)|.*(?:has|wants) access to this site.*|address and search bar|install .*|translate this page|downloads?|profile.*|google lens|share|minimize button|close button|full screen button|zoom button|(?:un)?mute (?:this )?(?:tab|site)|camera and microphone.*|tab \d+ of \d+|search tabs)$/i;
const ADDRESS_BAR = /^address and search bar$/i;

const isAddressBar = (n: MacNode): boolean => ADDRESS_BAR.test(n.label.trim()) || /omnibox|location ?bar/i.test(String(n.identifier ?? ''));

/**
 * Why Solomon will not perform this committing step in the operator's Chrome (a sentence to say), or null when the
 * fence allows it. `nodes` is a FRESH read of the Chrome window the step acts on; `target` the ONE resolved control.
 */
export function chromeDriveRefusal(input: { nodes: MacNode[]; kind: ChromeDriveKind; target?: MacNode | null }): string | null {
  if (input.kind === 'hotkey' || input.kind === 'window' || input.kind === 'menu') {
    return 'In your Chrome I only click and type on the page itself. Key shortcuts, menus and window actions can close or change your other tabs, so nothing was done.';
  }
  const omni = input.nodes.find(isAddressBar);
  const where = String(omni?.value ?? '').trim().toLowerCase();
  if (/^(?:chrome|chrome-extension|chrome-untrusted|devtools|about|edge):/.test(where) || /\b(?:password|passkey|autofill|payment|wallet)s?\b/.test(where)) {
    return "That is one of Chrome's own settings or password pages. That part is yours; nothing was done.";
  }
  if (input.nodes.some((n) => n.secure)) return 'This page is asking for a password. I never act on a sign-in page; that part is yours, and nothing was done.';
  const target = input.target ?? null;
  if (target && isAddressBar(target)) return 'Pages open in your Chrome through my screened opener, never by typing into the address bar. Nothing was typed.';
  if (target && input.kind === 'click' && BROWSER_UI_LABEL.test(target.label.trim()) && !/^(?:back|forward|reload)$/i.test(target.label.trim())) {
    return `"${target.label.slice(0, 60)}" is part of Chrome itself, not the page. I only act on the page; nothing was pressed.`;
  }
  return null;
}
