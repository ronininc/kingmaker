// VOICE DEVICE LANE — the governed voice bridge to the two device actuators that had no voice caller:
//   • ghost-os native Mac control ("open Notes", "open Finder and click New Folder") — the SAME
//     ghost-control-actuator + device-action governance the ROOT-only POST /api/device/mac-control uses.
//   • WhatsApp send/read ("whatsapp Sarah: running late", "any new whatsapp messages") — the SAME
//     login-portal session + WhatsApp Web DOM driver the comms autopilot releases acks through.
//
// DOCTRINE (voice-first, never auto-commit): a device intent PROPOSES only — spoken narration of exactly
// what will happen (app + action, or recipient + exact text) — and arms ONE pending action for the
// conversation. Nothing touches the device on the proposal turn. The operator's next turn decides: a
// plain yes executes the stored action once (atomic claim), a no cancels, anything else drops it.
//
// GATES (all fail-closed, all narrated honestly instead of silently falling through to web research):
//   • Mac control: SOLOMON_DEVICE_MAC_CONTROL_ENABLED (default off) + a configured ghost-os binary
//     (SOLOMON_GHOST_MCP_CMD). ghost-os NEVER opens or drives an external web browser: a browser/URL
//     intent returns a `liveWebBrowse` directive for Solomon's in-app browser and never reaches ghost-os.
//     HEADLESS (no window attached: Sol Ghost, the Linux service) there is no in-app browser: the operator's own
//     Chrome is the screen. The same intent returns `liveWebBrowse {url, target:'chrome', host}` for a page that
//     passed the research URL screening, and the launcher opens it. OPENING ONLY: nothing clicks or types in Chrome —
//     except in Sol Ghost (headless + Hands of Horus, operator-chrome-fence.ts): "click X in Chrome" is PROPOSED as a
//     governed mac_app action on his Google Chrome and runs once on his yes, every label/password fence applied.
//   • WhatsApp send: SOLOMON_DEVICE_SEND_ENABLED (the same live-send switch the ack release honours) +
//     a LIVE WhatsApp portal session (QR scanned once in the governed window).
//
// Parsing is deliberately STRICT (a leading control verb + a known Mac app, or the word "WhatsApp"), so
// ordinary questions ("show me cameras in Phoenix") never become device actions.

import type { DeviceAction } from './device-action-governance.js';
import { planDeviceAction } from './device-action-governance.js';
import type { DeviceRunState } from './device-action-executor.js';
import { macControlEnabled, isExternalBrowserApp, externalBrowserRefused } from './mac-control-intent.js';
import { operatorChromeDriveEnabled } from './operator-chrome-fence.js';
import { prohibitedLabelStep, runGhostControlAction, type GhostSessionFactory } from './ghost-control-actuator.js';
import { PROHIBITED_CONTROL_SPOKEN } from './control-surface/authority/prohibited-control-label.js';
import { macHands, macHandsConfigured, runMacHandsAction } from './mac-hands.js';
import { recordProvenMacAction } from './mac-control-recipe.js';
import { isAffirmation, unwrapQuotedReply } from './pending-production.js';
import { armPendingDeviceAction, peekPendingDeviceAction, takePendingDeviceAction, clearPendingDeviceAction, type PendingDeviceAction } from './pending-device-action.js';
import { deviceCommsSendEnabled } from './device-comms-send.js';
import { whatsappPortalSessionState } from './whatsapp-inbound-watcher.js';
import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { driveGovernedWrite, ensureLivePortalContext, readThroughLivePortalPage } from './governed-browser-write-runtime.js';
import { extractChatRowsFromHtml, parseUnreadChatRows, readWhatsappChatListHtml, type WhatsappUnreadChat } from './whatsapp-web-dom.js';
import { appendCommsEvent, listRecentCommsEvents } from './comms-ledger.js';
import { displaySurfaceAttached } from './turn-feed.js';
import type { WebUrlScreen } from './browser-web-bridge.js';
import { findWhatsappDesktop, sendThroughWhatsappApp } from './whatsapp-desktop.js';
import { executeGhostHandsPlan, isGhostHandsIntent, planGhostHandsTurn, resolveGhostHandsClarify, type GhostHandsPlan, type GhostHandsTurn } from './ghost-hands-lane.js';
import { findWebService } from './where-open.js';
import { resolveSpokenSite, type SpokenSiteResolution } from './spoken-site-resolver.js';
import { defaultEntityOpenDeps, parseEntityOpenAsk, resolveEntityOpen, stripAddress, type EntityOpenDeps } from './entity-intent-open.js';
import { runJxa } from './chrome-by-hands.js';
import { noCrmAnswer } from './home-crm.js';
import { executeKingmakerPlan, parseKingmakerIntent, planKingmakerTurn } from './kingmaker-by-hands.js';

// ── Result shape (the conversation route turns this into turn data; Kokoro speaks `spoken`) ─────────
export type VoiceDeviceRoute = 'mac-control' | 'whatsapp' | 'in-app-browser' | 'operator-chrome' | 'ghost-hands' | 'staff-comms';
export type VoiceDeviceDisposition =
  | 'DEVICE_ACTION_PROPOSED' | 'DEVICE_ACTION_EXECUTED' | 'DEVICE_ACTION_FAILED' | 'DEVICE_ACTION_CANCELLED'
  | 'DEVICE_LANE_DISABLED' | 'DEVICE_SESSION_REQUIRED' | 'DEVICE_CLARIFY' | 'DEVICE_READ' | 'IN_APP_BROWSER'
  | 'OPEN_IN_CHROME' | 'CHROME_OPEN_REFUSED';

/**
 * The open-a-page directive. With a display attached it is `{ url }` for Solomon's in-app browser (unchanged).
 * Headless (no window: Sol Ghost, the Linux service) it is `{ url, target: 'chrome', host }`: the launcher opens
 * this screened http(s) page in the operator's own Chrome and says whether it opened.
 */
export interface LiveWebBrowseDirective {
  url: string | null;
  target?: 'chrome';
  host?: string;
}

export interface VoiceDeviceTurn {
  route: VoiceDeviceRoute;
  spoken: string;
  confirmationRequired: boolean;
  executed: boolean;
  disposition: VoiceDeviceDisposition;
  output: Record<string, unknown>;
  /** Open this URL: in Solomon's in-app browser (display attached) or the operator's Chrome (headless). */
  liveWebBrowse?: LiveWebBrowseDirective;
}

// ── Parsing ─────────────────────────────────────────────────────────────────────────────────────────
const LEAD_RX = /^(?:(?:hey|ok(?:ay)?)\s+)?(?:solomon[,\s]+)?(?:(?:please|can you|could you|would you|will you|go ahead and|i want you to|i need you to)\s+)*/i;
function stripLead(text: string): string {
  // "Hey Mia, can you …" / "Mia, open …": the addressed name (any wake word the CRM leased) is not the command.
  return stripAddress(unwrapQuotedReply(text)).replace(LEAD_RX, '').replace(/[\s.!?]+$/, '').trim();
}

// Known native Mac apps (lower-case spoken form → canonical app name). Deliberately excludes names that
// collide with Solomon's own surfaces or research lanes (maps, news, weather, stocks, settings) and
// credential stores (Keychain, 1Password) — those are never ghost-os targets by voice.
const KNOWN_MAC_APPS: Record<string, string> = {
  notes: 'Notes', finder: 'Finder', messages: 'Messages', mail: 'Mail', calendar: 'Calendar',
  reminders: 'Reminders', terminal: 'Terminal', preview: 'Preview', music: 'Music', photos: 'Photos',
  'system settings': 'System Settings', 'system preferences': 'System Settings', 'mac settings': 'System Settings',
  contacts: 'Contacts', facetime: 'FaceTime', 'face time': 'FaceTime', pages: 'Pages', numbers: 'Numbers',
  keynote: 'Keynote', xcode: 'Xcode', textedit: 'TextEdit', 'text edit': 'TextEdit', calculator: 'Calculator',
  'activity monitor': 'Activity Monitor', 'app store': 'App Store', podcasts: 'Podcasts', books: 'Books',
  clock: 'Clock', 'voice memos': 'Voice Memos', freeform: 'Freeform', shortcuts: 'Shortcuts',
  'photo booth': 'Photo Booth', quicktime: 'QuickTime Player', 'quicktime player': 'QuickTime Player',
  'disk utility': 'Disk Utility', slack: 'Slack', spotify: 'Spotify', zoom: 'zoom.us', blender: 'Blender',
  godot: 'Godot', 'visual studio code': 'Visual Studio Code', 'vs code': 'Visual Studio Code', vscode: 'Visual Studio Code',
  figma: 'Figma', notion: 'Notion', obsidian: 'Obsidian', signal: 'Signal',
};
const REFUSED_APP_RX = /\b(?:solomon|keychain|1password|one password|password|passwords|bitwarden|lastpass)\b/i;
const OPEN_VERB_RX = /^(open|launch|focus|switch to|go to|bring up|pull up|visit|browse to|navigate to)\s+/i;
const CLICK_VERB_RX = /^(?:click|press|tap|hit|select)\s+(?:on\s+)?/i;
const DOMAIN_RX = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com|org|net|io|ai|dev|app|co|gov|edu|us|uk|ca|tv|me|info|biz|xyz|news)(?:\/[^\s]*)?)\b/i;

function cleanElement(raw: string): string {
  return raw.trim()
    .replace(/^(?:on\s+)?(?:the\s+)?/i, '')
    .replace(/^["“'‘](.*)["”'’]$/s, '$1')
    .replace(/\s+(?:button|menu item|menu|item|tab|link|icon)$/i, '')
    .replace(/^["“'‘](.*)["”'’]$/s, '$1')
    .trim()
    .slice(0, 120);
}

/** Resolve a spoken app phrase to a native app name, or null. `explicitApp` = the operator said "... app". */
function resolveMacApp(phrase: string, explicitApp: boolean): string | null {
  const key = phrase.trim().toLowerCase().replace(/^(?:the|my)\s+/, '').replace(/\s+(?:app|application)$/, '').replace(/\s+/g, ' ');
  if (!key || REFUSED_APP_RX.test(key)) return null;
  if (KNOWN_MAC_APPS[key]) return KNOWN_MAC_APPS[key];
  // An unlisted app is accepted only when the operator explicitly called it an app ("open the Foo app").
  if (explicitApp && /^[a-z0-9][\w .&+-]{0,39}$/i.test(key)) {
    return key.split(' ').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
  }
  return null;
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/[),.;]+$/, '');
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export type ParsedVoiceMacControl =
  | { kind: 'mac_app'; app: string; element: string | null }
  | { kind: 'browser'; browserName: string | null; url: string | null; /** A control named to click there ("… and click Scores"). */ element?: string | null;
    /** "open Chrome and go to gmail": the place named after the browser, when it is not a web address. */
    navTarget?: string | null;
    /** "open my Chrome": only the browser was named — open/focus the app, no site needed. */
    bareBrowser?: boolean };

/**
 * Strict voice parse of a native Mac-control intent. Recognised shapes:
 *   "open Notes" · "open Finder and click New Folder" · "in Finder, click New Folder" ·
 *   "click New Note in Notes" · "open the Foo app"
 * Anything that targets a web browser or a URL/domain ("open Chrome", "open safari and go to espn.com",
 * "go to espn.com") is returned as kind:'browser' — it is NEVER handed to ghost-os.
 */
export function parseVoiceMacControl(rawText: string): ParsedVoiceMacControl | null {
  // STT renders "espn.com" as "espn dot com".
  const text = stripLead(rawText).replace(/\s+dot\s+(?=[a-z]{2,}\b)/gi, '.');
  if (!text) return null;

  let appPhrase = '';
  let elementPhrase = '';
  let verb = '';
  const open = text.match(OPEN_VERB_RX);
  if (open) {
    verb = open[1].toLowerCase();
    const rest = text.slice(open[0].length);
    const split = rest.split(/\s*(?:,\s*|\s+and\s+(?:then\s+)?|\s+then\s+)(?=(?:click|press|tap|hit|select|go to|search|visit|navigate to|browse to)\b)/i);
    appPhrase = split[0] ?? '';
    const tail = split.slice(1).join(' ');
    if (tail && CLICK_VERB_RX.test(tail)) elementPhrase = tail.replace(CLICK_VERB_RX, '');
    else if (tail) elementPhrase = `__nav__:${tail}`;
  } else {
    const inFirst = text.match(/^in\s+(?:the\s+)?(.+?)(?:\s+app)?\s*,?\s+(?:click|press|tap|hit|select)\s+(.+)$/i);
    const clickFirst = text.match(/^(?:click|press|tap|hit)\s+(?:on\s+)?(.+?)\s+in\s+(?:the\s+)?(.+?)$/i);
    if (inFirst) { appPhrase = inFirst[1]; elementPhrase = inFirst[2]; }
    else if (clickFirst) { appPhrase = clickFirst[2]; elementPhrase = clickFirst[1]; }
    else return null;
  }

  // BROWSER / URL — redirected to the in-app browser, never ghost-os.
  const domainInText = text.match(DOMAIN_RX);
  const appWords = appPhrase.replace(/^(?:the|my)\s+/i, '').replace(/\s+(?:app|application)$/i, '').trim();
  const browserNamed = isExternalBrowserApp(appWords) || /\b(?:a|the|my|web)\s+browser\b/i.test(text);
  if (browserNamed || (domainInText && (verb || /\bbrowser\b/i.test(text)))) {
    let url: string | null = domainInText ? normalizeUrl(domainInText[1]) : null;
    if (!url) {
      const search = text.match(/\bsearch(?:\s+(?:google|the web))?\s+for\s+(.+)$/i);
      if (search) url = `https://www.google.com/search?q=${encodeURIComponent(search[1].trim())}`;
    }
    const browserElement = elementPhrase && !elementPhrase.startsWith('__nav__:') ? cleanElement(elementPhrase) : '';
    const navTarget = !url && elementPhrase.startsWith('__nav__:')
      ? elementPhrase.slice(8).replace(/^(?:go to|visit|navigate to|browse to|open|search(?: for)?)\s+/i, '').replace(/^(?:the|my)\s+/i, '').trim() || null
      : null;
    const bareBrowser = !url && !elementPhrase && !!verb && isExternalBrowserApp(appWords) && /^(?:open|launch|focus|switch to|bring up|pull up)$/i.test(verb.replace(/\s+up$/i, ' up'));
    return { kind: 'browser', browserName: browserNamed && isExternalBrowserApp(appWords) ? appWords : null, url, ...(browserElement ? { element: browserElement } : {}), ...(navTarget ? { navTarget } : {}), ...(bareBrowser ? { bareBrowser: true } : {}) };
  }

  const explicitApp = /\s+(?:app|application)$/i.test(appPhrase.trim());
  const app = resolveMacApp(appPhrase, explicitApp);
  if (!app) return null;
  const element = elementPhrase && !elementPhrase.startsWith('__nav__:') ? cleanElement(elementPhrase) : '';
  return { kind: 'mac_app', app, element: element || null };
}

export type ParsedVoiceWhatsapp =
  | { kind: 'send'; recipient: string; message: string; /** first-token recipient guess (no delimiter) */ loose?: boolean }
  | { kind: 'read' };

const WA = 'whats\\s?app';
const SAY = '(?:\\s*:\\s*|\\s+saying\\s+|\\s+that\\s+says\\s+|\\s+that\\s+|\\s*,\\s*)';
// With no "whatsapp" anchor between name and body, only an unambiguous delimiter may split them.
const SAY_STRICT = '(?:\\s*:\\s*|\\s+saying\\s+|\\s+that\\s+says\\s+)';
const WA_SEND_PATTERNS: RegExp[] = [
  // "send Sarah a whatsapp saying ..."
  new RegExp(`^(?:send|shoot|drop)\\s+(.+?)\\s+an?\\s+${WA}(?:\\s+message)?${SAY}(.+)$`, 'i'),
  // "send a whatsapp to Sarah saying ..."
  new RegExp(`^(?:send|shoot|drop|write)\\s+an?\\s+${WA}(?:\\s+message)?\\s+to\\s+(.+?)${SAY}(.+)$`, 'i'),
  // "message Sarah on whatsapp: ..." / "tell Sarah on whatsapp that ..."
  new RegExp(`^(?:message|text|tell|send|write|ping)\\s+(.+?)\\s+(?:on|via|over|through|in)\\s+${WA}${SAY}?(.+)$`, 'i'),
  // "whatsapp Sarah: ..." / "whatsapp Sarah saying ..."
  new RegExp(`^${WA}\\s+(.+?)${SAY_STRICT}(.+)$`, 'i'),
  // "whatsapp Sarah running late" — first token is the recipient (the narration repeats it back).
  new RegExp(`^${WA}\\s+(\\S+)\\s+(.+)$`, 'i'),
];
const WA_READ_RX = new RegExp(`^(?:(?:read|check|show|open|pull up)\\s+(?:me\\s+)?(?:my\\s+)?(?:new\\s+|latest\\s+|unread\\s+)?${WA}|(?:any|are there any|do i have any|have i got any|got any)\\s+(?:new\\s+|unread\\s+)?${WA}|what(?:'s| is| are)\\s+(?:new\\s+)?(?:on|in)\\s+(?:my\\s+)?${WA}|(?:new|unread)\\s+${WA})`, 'i');

// THE OPERATOR'S MESSENGER WITHOUT NAMING IT (operator 2026-10-07: "send yordan ospina (x)" should drive his WhatsApp
// like Siri). Only when WhatsApp is his messenger on this Mac (defaultMessengerIsWhatsapp). The name/body split is
// either an explicit delimiter (comma, colon, "saying", "that says") or the run of Capitalised words the speech
// recogniser writes for a name; the read-back before the yes shows the split, and the send only goes to a chat whose
// name WhatsApp finds. Never a money amount, never "send it/the report/an email" (other lanes own those).
const BARE_SEND_VERB = '(?:send|message|msg|text)';
const BARE_DELIM = /^(?:send|message|msg|text)\s+(?:a\s+message\s+to\s+|a\s+text\s+to\s+)?(.+?)(?:\s*[:,]\s*|\s+saying\s+|\s+that\s+says\s+)(.+)$/i;
const BARE_NAMED = new RegExp(`^${BARE_SEND_VERB}\\s+((?:[A-Z][\\p{L}'’.-]*)(?:\\s+[A-Z][\\p{L}'’.-]*){0,2})\\s+(.+)$`, 'iu');
const NOT_A_RECIPIENT = /^(?:me|myself|it|this|that|these|those|them|him|her|us|the|a|an|my|your|our|their|everyone|everybody|all|an?\s+email|email|emails|money|payment)\b/i;
const NOT_A_MESSAGE = /^(?:the|a|an|my|this|that|these|those|it|them)\b/i;
const MONEY_AMOUNT = /(?:[$€£¥]\s*\d|\b\d[\d,.]*\s*(?:dollars?|bucks|usd|euros?|pesos?)\b)/i;

/** "send Yordan Ospina, are we still on?" → recipient + message, when WhatsApp is the messenger. Pure. */
export function parseBareMessengerSend(rawText: string): Extract<ParsedVoiceWhatsapp, { kind: 'send' }> | null {
  const text = stripLead(rawText).replace(/[\s.!]+$/, '').trim();
  if (!new RegExp(`^${BARE_SEND_VERB}\\s`, 'i').test(text)) return null;
  let m = BARE_DELIM.exec(text);
  // The capitalised-name split must see the original casing (the recogniser capitalises names, not words).
  if (!m) {
    const named = /^(?:[Ss]end|[Mm]essage|[Mm]sg|[Tt]ext)\s+((?:[A-Z][^\s]*)(?:\s+[A-Z][^\s]*){0,2})\s+(.+)$/.exec(text);
    m = named && BARE_NAMED.test(text) ? named : null;
  }
  if (!m) return null;
  const recipient = m[1]!.trim().replace(/^(?:to)\s+/i, '').replace(/[,:]+$/, '').trim();
  const message = m[2]!.trim().replace(/^["“'‘](.*)["”'’]$/s, '$1').trim();
  if (!recipient || !message || recipient.split(/\s+/).length > 4) return null;
  if (NOT_A_RECIPIENT.test(recipient) || NOT_A_MESSAGE.test(message) || MONEY_AMOUNT.test(`${recipient} ${message}`)) return null;
  if (new RegExp(`\\b${WA}\\b`, 'i').test(text)) return null; // the WhatsApp-anchored grammar owns those
  return { kind: 'send', recipient: recipient.slice(0, 120), message: message.slice(0, 2_000) };
}

/** Is WhatsApp the operator's messenger here? SOLOMON_DEFAULT_MESSENGER wins; otherwise yes when the app is installed. */
export function defaultMessengerIsWhatsapp(env: NodeJS.ProcessEnv = process.env, installed: () => boolean = () => findWhatsappDesktop() !== null): boolean {
  const set = String(env.SOLOMON_DEFAULT_MESSENGER ?? '').trim().toLowerCase();
  if (set) return set === 'whatsapp';
  return installed();
}

/** Strict voice parse of a WhatsApp send/read. Only fires when the utterance names WhatsApp. */
export function parseVoiceWhatsapp(rawText: string): ParsedVoiceWhatsapp | null {
  const text = stripLead(rawText);
  if (!new RegExp(`\\b${WA}\\b`, 'i').test(text)) return null;
  if (WA_READ_RX.test(text)) return { kind: 'read' };
  for (const [index, rx] of WA_SEND_PATTERNS.entries()) {
    const m = text.match(rx);
    if (!m) continue;
    const recipient = m[1].trim().replace(/^(?:to|the)\s+/i, '').replace(/[,:]+$/, '').trim();
    const message = m[2].trim().replace(/^["“'‘](.*)["”'’]$/s, '$1').trim();
    if (!recipient || !message || /^(?:me|myself|a|an|message)$/i.test(recipient)) continue;
    if (new RegExp(`\\b${WA}\\b`, 'i').test(recipient)) continue;
    return { kind: 'send', recipient: recipient.slice(0, 120), message: message.slice(0, 2_000), ...(index === WA_SEND_PATTERNS.length - 1 ? { loose: true } : {}) };
  }
  return null;
}

// Confirmation grammar for a pending DEVICE action. The shared affirmation (yes / go ahead / do it) plus
// the action-verb replies an operator naturally says to a device proposal ("send it", "yes, click it").
const DEVICE_YES_RX = /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?)[,\s]+)?(?:please\s+)?(?:send it|send|click it|press it|open it|do it|go|go ahead)(?:\s+(?:now|please))?$/i;
const DEVICE_NO_RX = /^(?:(?:hey\s+)?solomon[,\s]+)?(?:no|nope|nah|don'?t|do not|cancel|stop|never ?mind|abort|hold off|not now|scratch that|forget it)\b/i;
export function isDeviceConfirmation(text: string): boolean {
  const t = unwrapQuotedReply(text).replace(/[\s.!]+$/, '').trim();
  return isAffirmation(t) || DEVICE_YES_RX.test(t);
}
export function isDeviceDecline(text: string): boolean { return DEVICE_NO_RX.test(unwrapQuotedReply(text)); }

// ── Dependencies (injectable so the whole lane is provable without a Mac, ghost-os or a browser) ─────
export interface VoiceDeviceLaneDeps {
  macControlEnabled?: () => boolean;
  ghostConfigured?: () => boolean;
  ghostSessionFactory?: GhostSessionFactory;
  runGhost?: typeof runGhostControlAction;
  recordProven?: (name: string, action: DeviceAction, run: DeviceRunState & { ghostAvailable?: boolean }) => void;
  sendEnabled?: () => boolean;
  whatsappPortal?: (tenantId: string) => { status: string; account: string; reason: string };
  whatsappEnsureLive?: (tenantId: string, account: string) => Promise<{ ok: boolean; reason: string }>;
  whatsappSend?: (input: { tenantId: string; userId: string; account: string; chatTitle: string; message: string }) => Promise<{ applied: boolean; reason: string }>;
  whatsappReadUnread?: (tenantId: string, account: string) => Promise<{ ok: boolean; chats: WhatsappUnreadChat[]; reason: string }>;
  whatsappKnownChats?: (tenantId: string) => string[];
  whatsappRecordSent?: (tenantId: string, chatTitle: string, message: string) => void;
  /** The WhatsApp app on this Mac (null when not installed or an empty shell). SOLOMON_WHATSAPP_TRANSPORT=web never uses it. */
  whatsappDesktop?: () => { path: string } | null;
  /** Send through the WhatsApp app by device control, after the operator's yes. applied = seen in the chat. */
  whatsappDesktopSend?: (input: { chatTitle: string; message: string }) => Promise<{ applied: boolean; reason: string }>;
  /** Is WhatsApp the messenger "send <name> <message>" uses when WhatsApp is not named? */
  defaultMessengerWhatsapp?: () => boolean;
  now?: () => number;
  /** Is a window showing this tenant? No → the operator's Chrome is the browser (turn-feed displaySurfaceAttached). */
  displayAttached?: (tenantId: string) => boolean;
  /** The URL screening a page must pass before Chrome is told to open it (browser-web-bridge screenWebUrl). */
  screenChromeUrl?: (url: string) => Promise<WebUrlScreen>;
  /** Sol Ghost (headless + Hands of Horus): may a click in the operator's own Chrome be PROPOSED (operator-chrome-fence)? */
  chromeDrive?: () => boolean;
  /** Sol Ghost: plan a turn where the app is open (ghost-hands-lane.ts), or null when the words are not that lane's. */
  ghostHandsPlan?: (input: { tenantId: string; conversationId: string; userText: string }) => Promise<GhostHandsTurn | null>;
  /** Sol Ghost: the answer to a pending "which one?" (ghost-hands-lane.ts). */
  ghostHandsClarify?: (input: { tenantId: string; conversationId: string; userText: string }) => GhostHandsTurn | null;
  /** Sol Ghost: run an armed where-open plan once, after the operator's yes. */
  ghostHandsExecute?: (plan: GhostHandsPlan) => Promise<{ ok: boolean; spoken: string; phase: string; commitsLanded: number; detail: string }>;
  /** Sol Ghost in the Kingmaker seat of his CRM (kingmaker-by-hands.ts), or null when the words are not that lane's. */
  kingmakerPlan?: (input: { tenantId: string; conversationId: string; userText: string }) => Promise<GhostHandsTurn | null>;
  /** Open (or bring forward) Google Chrome itself — no page. Apple events; never `open -a`. */
  openChromeApp?: () => Promise<{ ok: boolean; reason: string }>;
  /** Hosts this Mac's Chrome is signed into (chromeSignedInHosts, host names only) for the spoken-site resolver. */
  signedInHosts?: () => string[];
  /** Keyless page fetch + web search for "open <entity> [latest episode | menu | store] [on YouTube]". */
  entityOpen?: () => Promise<EntityOpenDeps>;
}

const defaultDeps: Required<VoiceDeviceLaneDeps> = {
  macControlEnabled: () => macControlEnabled(),
  // The selected hands (SOLOMON_MAC_HANDS: ghost-os by default, or Peekaboo) behind the same governed runner.
  ghostConfigured: () => macHandsConfigured(),
  ghostSessionFactory: undefined as unknown as GhostSessionFactory,
  runGhost: runMacHandsAction,
  recordProven: (name, action, run) => { recordProvenMacAction(name, action, run); },
  sendEnabled: () => deviceCommsSendEnabled(),
  whatsappPortal: (tenantId) => whatsappPortalSessionState(tenantId),
  whatsappEnsureLive: async (tenantId, account) => {
    const adapter = getPortalAdapter('whatsapp');
    if (!adapter) return { ok: false, reason: 'the WhatsApp portal adapter is not registered' };
    const r = await ensureLivePortalContext({ provider: 'whatsapp', adapter, domain: '', account, tenantId });
    return { ok: r.ok, reason: r.reason };
  },
  whatsappSend: async ({ tenantId, userId, account, chatTitle, message }) => {
    const adapter = getPortalAdapter('whatsapp');
    if (!adapter) return { applied: false, reason: 'the WhatsApp portal adapter is not registered' };
    const write = await driveGovernedWrite({
      provider: 'whatsapp', adapter, action: 'send-message', params: { chatTitle, message },
      domain: '', account, tenantId, userId, operatorConfirmed: true, // the operator's spoken yes
    });
    return { applied: write.applied, reason: write.reason };
  },
  whatsappReadUnread: async (tenantId, account) => {
    const adapter = getPortalAdapter('whatsapp');
    if (!adapter) return { ok: false, chats: [], reason: 'the WhatsApp portal adapter is not registered' };
    const read = await readThroughLivePortalPage<string>({ provider: 'whatsapp', adapter, domain: '', account, tenantId, read: (page) => readWhatsappChatListHtml(page) });
    if (!read.ok || !read.data) return { ok: false, chats: [], reason: read.reason || 'the chat list could not be read' };
    const { rows, drift } = extractChatRowsFromHtml(read.data);
    if (rows.length === 0 && drift.length) return { ok: false, chats: [], reason: drift.join(' | ') };
    return { ok: true, chats: parseUnreadChatRows(rows).chats, reason: '' };
  },
  whatsappKnownChats: (tenantId) => {
    try {
      const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
      const titles = listRecentCommsEvents(tenantId, since, 200)
        .filter((e) => e.channel === 'whatsapp')
        .map((e) => (e.threadKey.startsWith('group:') ? e.threadKey.slice(6) : e.threadKey) || e.contactLabel || '')
        .filter(Boolean);
      return [...new Set(titles)];
    } catch { return []; }
  },
  whatsappRecordSent: (tenantId, chatTitle, message) => {
    appendCommsEvent({ tenantId, channel: 'whatsapp', direction: 'OUT', contactHandle: chatTitle, contactLabel: chatTitle, threadKey: chatTitle, summary: `sent by voice: ${message.slice(0, 250)}`, state: 'NEW' });
  },
  whatsappDesktop: () => (String(process.env.SOLOMON_WHATSAPP_TRANSPORT ?? '').trim().toLowerCase() === 'web' ? null : findWhatsappDesktop()),
  whatsappDesktopSend: (input) => sendThroughWhatsappApp(input, { runGhost: runMacHandsAction }),
  defaultMessengerWhatsapp: () => defaultMessengerIsWhatsapp(),
  now: () => Date.now(),
  displayAttached: (tenantId) => displaySurfaceAttached(tenantId),
  screenChromeUrl: async (url) => (await import('./browser-web-bridge.js')).screenWebUrl(url, 'the operator asked to open this page in Chrome', { allowHttp: true }),
  chromeDrive: () => operatorChromeDriveEnabled(),
  ghostHandsPlan: (input) => planGhostHandsTurn(input),
  ghostHandsClarify: (input) => resolveGhostHandsClarify(input),
  // A CRM plan (a machine run, tonight's run, a morning batch send) goes through the Kingmaker wrapper, which runs it on
  // the SAME executor and then offers the next batch control.
  ghostHandsExecute: (plan) => (plan.origin === 'page' ? executeGhostHandsPlan(plan) : executeKingmakerPlan(plan)),
  kingmakerPlan: (input) => planKingmakerTurn(input),
  openChromeApp: async () => {
    if (process.platform !== 'darwin') return { ok: false, reason: 'not a Mac' };
    try {
      await runJxa("function run(){ var c = Application('Google Chrome'); c.activate(); if (c.windows.length === 0) { c.Window().make(); } return 'ok'; }", [], { timeoutMs: 10_000 });
      return { ok: true, reason: '' };
    } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
  },
  signedInHosts: undefined as unknown as () => string[],
  entityOpen: () => defaultEntityOpenDeps(),
};

function withDefaults(deps: VoiceDeviceLaneDeps): Required<VoiceDeviceLaneDeps> {
  const merged = { ...defaultDeps } as Required<VoiceDeviceLaneDeps>;
  for (const [k, v] of Object.entries(deps)) if (v !== undefined) (merged as unknown as Record<string, unknown>)[k] = v;
  return merged;
}

function quote(s: string, n = 160): string { const t = s.trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; }

// ── Mac control ─────────────────────────────────────────────────────────────────────────────────────
function browserTurn(parsed: Extract<ParsedVoiceMacControl, { kind: 'browser' }>): VoiceDeviceTurn {
  const where = parsed.url ? parsed.url.replace(/^https?:\/\//, '').replace(/\/$/, '') : null;
  const named = parsed.browserName ? ` I don't drive ${parsed.browserName} or any outside browser.` : '';
  return {
    route: 'in-app-browser',
    spoken: where
      ? `Opening ${where} in Solomon's own browser.${named}`
      : `Opening Solomon's own browser.${named} Tell me the site you want.`,
    confirmationRequired: false,
    executed: false,
    disposition: 'IN_APP_BROWSER',
    output: { liveWebBrowse: { url: parsed.url }, externalBrowserRefused: true, browserName: parsed.browserName },
    liveWebBrowse: { url: parsed.url },
  };
}

// ── The operator's Chrome (headless) ───────────────────────────────────────────────────────────────
// Reads and opening only. A click, a typed word, a sign-in or a purchase in Chrome is never asked of the launcher:
// the page opens and the line says plainly that nothing will be clicked or typed there.
const CHROME_ACT_RX = /\b(?:click|press|tap|hit|select|type|fill(?: in| out)?|enter|sign in|log ?in|sign up|submit|buy|pay|check ?out|purchase)\b/i;

function spokenWhere(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '');
    if (/(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) && parsed.pathname === '/search') {
      const q = (parsed.searchParams.get('q') ?? '').trim();
      if (q) return `a Google search for ${quote(q, 80)}`;
    }
    const path = parsed.pathname.replace(/\/+$/, '');
    return path && path.length <= 40 ? `${host}${path}` : host;
  } catch { return quote(url, 60); }
}

function chromeRefusalLine(screen: Extract<WebUrlScreen, { ok: false }>, host: string): string {
  switch (screen.code) {
    case 'POSTURE': return `Web browsing is off while I'm in local-only mode, so I didn't open ${host}.`;
    case 'ONLINE_MODE': return `Online Mode is off, so I didn't open ${host}. Turn Internet Access on in Settings first.`;
    case 'EGRESS': return `That link carries private details, so I won't send it out to ${host}.`;
    case 'ADDRESS': return `${host} doesn't lead to a public website I can find, so I didn't open it.`;
    default: return `That isn't a web address I can open, so nothing was opened.`;
  }
}

// Sol Ghost: a click named in his Chrome is proposed — but never a sign-in, a typed word or a purchase by voice.
const CHROME_CLICK_ONLY_RX = /\b(?:type|fill(?: in| out)?|enter|sign\s*in|log\s*in|sign\s*up|submit|buy|pay|check\s*out|purchase|password|subscribe|donate)\b/i;

/**
 * Sol Ghost: arm ONE governed click in the operator's Chrome (navigate/read benign, the click one commit on his yes).
 * Null when the words don't name a proposable click; a refusal turn when a gate or a fence says no.
 */
function proposeChromeClick(tenantId: string, conversationId: string, text: string, element: string, opening: string | null, d: Required<VoiceDeviceLaneDeps>): { spoken: string; armed: boolean; output: Record<string, unknown> } {
  const app = 'Google Chrome';
  if (CHROME_CLICK_ONLY_RX.test(element)) return { armed: false, spoken: "Signing in, typing and buying in Chrome are yours; I didn't click anything.", output: { refused: 'CHROME_CREDENTIAL_OR_MONEY' } };
  if (!d.macControlEnabled()) return { armed: false, spoken: "Mac control is switched off, so I won't click in Chrome. Nothing was clicked.", output: { gate: 'SOLOMON_DEVICE_MAC_CONTROL_ENABLED' } };
  if (!d.ghostConfigured()) return { armed: false, spoken: "Hands of Horus isn't set up, so I can't click in Chrome. Nothing was clicked.", output: { gate: 'SOLOMON_PEEKABOO_MCP_CMD' } };
  const action: DeviceAction = { surface: 'mac_app', appTarget: app, intent: text.slice(0, 400), steps: [
    { kind: 'navigate', describe: 'find your Chrome window', target: app },
    { kind: 'read', describe: 'read the Chrome window' },
    { kind: 'click', describe: `click "${element}" in Chrome`, target: element },
  ] };
  if (externalBrowserRefused(action)) return { armed: false, spoken: "I don't click in Chrome here. Nothing was clicked.", output: { refused: 'EXTERNAL_BROWSER_REFUSED' } };
  const prohibited = prohibitedLabelStep(action);
  if (prohibited) return { armed: false, spoken: PROHIBITED_CONTROL_SPOKEN, output: { refused: 'PROHIBITED_CONTROL_LABEL', reasons: prohibited.reasons } };
  const plan = planDeviceAction(action);
  if (plan.verdict === 'REFUSED') return { armed: false, spoken: plan.narration, output: { plan } };
  const narration = `${opening ? `${opening} ` : ''}Then I'll click "${quote(element, 80)}" in your Chrome. Say yes to go ahead, or no to cancel.`;
  armPendingDeviceAction(tenantId, conversationId, { kind: 'mac_control', action, app, element, confirmStepIndex: plan.confirmBeforeStep, narration, armedAtMs: d.now() });
  return { armed: true, spoken: narration, output: { action, plan: { verdict: plan.verdict, confirmBeforeStep: plan.confirmBeforeStep }, awaitingConfirm: true } };
}

async function operatorChromeTurn(text: string, parsed: Extract<ParsedVoiceMacControl, { kind: 'browser' }>, d: Required<VoiceDeviceLaneDeps>, ids: { tenantId: string; conversationId: string } | null = null): Promise<VoiceDeviceTurn> {
  const actAsked = CHROME_ACT_RX.test(stripLead(text).replace(/\s+dot\s+(?=[a-z]{2,}\b)/gi, '.').replace(DOMAIN_RX, ' '));
  // Sol Ghost: a named click becomes a governed proposal (one yes, one click) instead of a flat refusal.
  if (actAsked && parsed.element && ids && d.chromeDrive()) {
    let opening: string | null = null;
    let directive: LiveWebBrowseDirective | undefined;
    if (parsed.url) {
      const opened = await operatorChromeTurn(text.replace(CHROME_ACT_RX, ' '), { ...parsed, element: null }, d);
      if (!opened.liveWebBrowse) return opened;
      directive = opened.liveWebBrowse;
      opening = opened.spoken.replace(/\s*I only open pages[^.]*\.[^.]*\.?$/, '').trim();
    }
    const proposal = proposeChromeClick(ids.tenantId, ids.conversationId, text, parsed.element, opening, d);
    return {
      route: proposal.armed ? 'mac-control' : 'operator-chrome', confirmationRequired: proposal.armed, executed: false,
      disposition: proposal.armed ? 'DEVICE_ACTION_PROPOSED' : directive ? 'OPEN_IN_CHROME' : 'DEVICE_ACTION_FAILED',
      spoken: proposal.armed ? proposal.spoken : `${opening ? `${opening} ` : ''}${proposal.spoken}`,
      output: { opener: 'chrome', browserName: parsed.browserName, element: parsed.element, ...proposal.output, liveWebBrowse: directive ?? null },
      ...(directive ? { liveWebBrowse: directive } : {}),
    };
  }
  const actNote = actAsked ? " I only open pages in Chrome; I don't click or type there." : '';
  const base = { opener: 'chrome', browserName: parsed.browserName, clickOrTypeRefused: actAsked };
  if (!parsed.url && parsed.navTarget) {
    const site = siteFor(parsed.navTarget, d);
    if (site?.kind === 'match') return operatorChromeTurn(text, { ...parsed, url: site.url, navTarget: null }, d, ids);
    if (site?.kind === 'ambiguous') return askWhichOf(site, text, d, ids, base);
  }
  if (!parsed.url && parsed.bareBrowser && !actAsked) {
    const opened = await d.openChromeApp();
    return {
      route: 'operator-chrome', confirmationRequired: false, executed: opened.ok, disposition: opened.ok ? 'OPEN_IN_CHROME' : 'DEVICE_ACTION_FAILED',
      spoken: opened.ok ? 'Chrome is open.' : "I couldn't bring Chrome up on this Mac.",
      output: { ...base, chromeApp: true, opened: opened.ok, ...(opened.ok ? {} : { reason: quote(opened.reason, 200) }), liveWebBrowse: null },
    };
  }
  if (!parsed.url) {
    if (ids) rememberChromeClarify(ids.tenantId, ids.conversationId, text, d.now());
    return {
      route: 'operator-chrome', confirmationRequired: false, executed: false, disposition: 'DEVICE_CLARIFY',
      spoken: `Which site should I open in Chrome?${actNote}`,
      output: { ...base, liveWebBrowse: null },
    };
  }
  let host = parsed.url;
  try { host = new URL(parsed.url).hostname.replace(/^www\./i, ''); } catch { /* the screen below refuses it */ }
  let screen: WebUrlScreen;
  try { screen = await d.screenChromeUrl(parsed.url); } catch (error) { screen = { ok: false, code: 'SHAPE', reason: error instanceof Error ? error.message : String(error) }; }
  if (!screen.ok) {
    return {
      route: 'operator-chrome', confirmationRequired: false, executed: false, disposition: 'CHROME_OPEN_REFUSED',
      spoken: chromeRefusalLine(screen, host),
      output: { ...base, requestedUrl: parsed.url, refused: screen.code ?? 'SHAPE', reason: quote(screen.reason, 240), liveWebBrowse: null },
    };
  }
  const directive: LiveWebBrowseDirective = { url: screen.url, target: 'chrome', host: new URL(screen.url).hostname.replace(/^www\./i, '') };
  // The line is the intent; the launcher opens the page and says whether it did. Nothing is claimed as done here.
  return {
    route: 'operator-chrome', confirmationRequired: false, executed: false, disposition: 'OPEN_IN_CHROME',
    spoken: `Opening ${spokenWhere(screen.url)}.${actNote}`,
    output: { ...base, liveWebBrowse: directive },
    liveWebBrowse: directive,
  };
}

/**
 * "pull up the latest Patrick Bet David episode on youtube.com" / "open Patrick Bet-David in my Chrome": the entity plus
 * the intent the words carry resolve to the deepest useful page in one go (entity-intent-open.ts), opened in his Chrome.
 * Null when the words name an app, a web address, or a site this Mac already knows (the plain opener handles those).
 * A miss is one honest line; never a connector demand, never a page body read aloud.
 */
async function entityOpenTurn(text: string, d: Required<VoiceDeviceLaneDeps>, ids: { tenantId: string; conversationId: string } | null): Promise<VoiceDeviceTurn | null> {
  const ask = parseEntityOpenAsk(text);
  if (!ask) return null;
  const mac = parseVoiceMacControl(stripAddress(text));
  if (mac?.kind === 'mac_app') return null;
  if (ask.intent === 'official' && !ask.destination && siteFor(ask.entity, d)) return null;
  let deps: EntityOpenDeps;
  try { deps = await d.entityOpen(); } catch { return null; }
  const found = await resolveEntityOpen(ask, deps);
  if (found.kind === 'miss') {
    return { route: 'operator-chrome', confirmationRequired: false, executed: false, disposition: 'DEVICE_READ', spoken: found.spoken, output: { opener: 'chrome', entityOpen: ask, found: false, liveWebBrowse: null } };
  }
  const turn = await operatorChromeTurn(`open ${found.url} in chrome`, { kind: 'browser', browserName: null, url: found.url }, d, ids);
  return turn.disposition === 'OPEN_IN_CHROME'
    ? { ...turn, spoken: found.spoken, output: { ...turn.output, entityOpen: ask, title: found.title } }
    : { ...turn, output: { ...turn.output, entityOpen: ask } };
}

/** A spoken site name → the catalog service, else the fuzzy match among signed-in + known sites. */
function siteFor(phrase: string, d: Required<VoiceDeviceLaneDeps>): SpokenSiteResolution {
  const service = findWebService(phrase);
  const asService: SpokenSiteResolution = service ? { kind: 'match', url: service.webUrl, domain: service.hosts[0] ?? '', label: service.name, score: 0 } : null;
  // A CRM under a public site's path (ronininc.org/admin) opens only when the CRM itself is named; "ronin inc" is the site.
  if (service && (!service.pathPrefix || /\b(?:crm|admin)\b/i.test(phrase))) return asService;
  return resolveSpokenSite(phrase, { ...(d.signedInHosts ? { signedInHosts: d.signedInHosts } : {}) }) ?? asService;
}

function siteName(o: { url: string }): string { return spokenWhere(o.url); }

function askWhichOf(site: Extract<SpokenSiteResolution, { kind: 'ambiguous' }>, original: string, d: Required<VoiceDeviceLaneDeps>, ids: { tenantId: string; conversationId: string } | null, base: Record<string, unknown>): VoiceDeviceTurn {
  if (ids) rememberChromeClarify(ids.tenantId, ids.conversationId, original, d.now());
  const [a, b] = site.options;
  return {
    route: 'operator-chrome', confirmationRequired: false, executed: false, disposition: 'DEVICE_CLARIFY',
    spoken: `${siteName(a)} or ${siteName(b)}?`,
    output: { ...base, ambiguousSites: site.options.map((o) => o.url), liveWebBrowse: null },
  };
}

// ── "Which site should I open in Chrome?" — the reply binds to the question ─────────────────────────────────
// Live 2026-10-08 (Kingmaker on a second Mac): the clarify was asked, and the operator's short replies ("that's not my
// CRM") were each re-routed to the CRM lane, which asked its OWN question; Chrome never opened. The question is now
// remembered per conversation, and the next short reply is resolved against it: an answer opens that site (through the
// same screened opener), a correction re-asks without guessing, a cancel drops it. Opening a page is the only thing
// this can do — nothing gated (sends, money, connector writes) is ever reached from here.
const CHROME_CLARIFY_TTL_MS = 2 * 60 * 1000;
const chromeClarify = new Map<string, { original: string; atMs: number }>();
const clarifyKey = (tenantId: string, conversationId: string) => `${tenantId}\x00${conversationId}`;

function rememberChromeClarify(tenantId: string, conversationId: string, original: string, now: number): void {
  chromeClarify.set(clarifyKey(tenantId, conversationId), { original, atMs: now });
  while (chromeClarify.size > 500) { const k = chromeClarify.keys().next().value as string | undefined; if (k === undefined) break; chromeClarify.delete(k); }
}
export function hasPendingChromeClarify(tenantId: string, conversationId: string, now = Date.now()): boolean {
  const e = chromeClarify.get(clarifyKey(tenantId, conversationId));
  return Boolean(e && now - e.atMs <= CHROME_CLARIFY_TTL_MS);
}
export function __resetChromeClarifyForTests(): void { chromeClarify.clear(); }

export type ClarifyReply = { kind: 'cancel' } | { kind: 'correction'; target: string | null } | { kind: 'answer'; target: string } | null;
const CANCEL_RX = /^(?:no|nope|nah)?[\s,.!]*(?:never ?mind|cancel(?: that| it)?|forget it|forget (?:about )?it|stop|nothing|don'?t bother|skip it)[\s.!]*$/i;
const CORRECTION_RX = /^(?:no[\s,.!]+|nope[\s,.!]+|nah[\s,.!]+)?(?:(?:that'?s|that is|thats|it'?s|it is) not (?:it|that|the right (?:one|site)|my [\w .-]+|the [\w .-]+|what i (?:meant|said|wanted))|not (?:that|this|it|my [\w .-]+|the [\w .-]+)(?: one)?|wrong (?:one|site|page|tab|account|crm|thing)|the other (?:one|site|account)|(?:i )?(?:meant|mean|said) (?:the other|something else)|no)\b/i;
const MEANT_RX = /\b(?:i (?:meant|mean|said|want(?:ed)?)|it'?s|it is|use|open|try|the one (?:called|named)|i need)\s+(?:the |my )?(.+?)\s*[.!]?$/i;

/**
 * Classify a reply to a pending "which site?" question. Pure. Null = not a reply to it (a new request: the question
 * is dropped and normal routing runs). Long sentences are never treated as answers.
 */
export function classifyClarifyReply(text: string): ClarifyReply {
  const t = unwrapQuotedReply(String(text ?? '')).trim().replace(/\s+/g, ' ');
  if (!t || t.split(' ').length > 10) return null;
  if (CANCEL_RX.test(t)) return { kind: 'cancel' };
  if (CORRECTION_RX.test(t)) {
    // "no, I meant gmail" / "that's not my CRM, it's gmail": the part after the correction names the right one.
    const rest = t.replace(CORRECTION_RX, '').replace(/^[\s,.;:!-]+/, '');
    const meant = rest.match(MEANT_RX)?.[1] ?? (rest && !/^(?:one|that|this)\b/i.test(rest) ? rest : '');
    const target = meant.replace(/^(?:but |rather )/i, '').replace(/[.!?]+$/, '').trim();
    return { kind: 'correction', target: target || null };
  }
  const bare = t.replace(/^(?:um+|uh+|ok(?:ay)?|so|yeah|yes)[\s,]+/i, '').replace(/^(?:that'?s|that is|it'?s|it is|i mean|i meant)\s+/i, '').replace(/^(?:open |go to |use |try )/i, '').replace(/\s+(?:in|on) (?:google )?chrome$/i, '').replace(/^(?:the |my )/i, '').replace(/[.!?]+$/, '').trim();
  if (!bare || bare.split(' ').length > 5) return null;
  return { kind: 'answer', target: bare };
}

async function answerChromeClarify(tenantId: string, conversationId: string, userText: string, d: Required<VoiceDeviceLaneDeps>): Promise<VoiceDeviceTurn | null> {
  const key = clarifyKey(tenantId, conversationId);
  const pending = chromeClarify.get(key);
  if (!pending) return null;
  chromeClarify.delete(key);
  if (d.now() - pending.atMs > CHROME_CLARIFY_TTL_MS) return null;
  const reply = classifyClarifyReply(userText);
  if (!reply) return null;
  const ask = (spoken: string): VoiceDeviceTurn => {
    rememberChromeClarify(tenantId, conversationId, pending.original, d.now());
    return { route: 'operator-chrome', confirmationRequired: false, executed: false, disposition: 'DEVICE_CLARIFY', spoken,
      output: { opener: 'chrome', clarifyReply: reply.kind, original: quote(pending.original, 200), liveWebBrowse: null } };
  };
  if (reply.kind === 'cancel') {
    return { route: 'operator-chrome', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_CANCELLED',
      spoken: "Okay, I won't open anything.", output: { opener: 'chrome', clarifyReply: 'cancel', cancelled: true } };
  }
  const target = reply.kind === 'answer' ? reply.target : reply.target;
  if (!target) return ask('Got it, not that one. Which site should I open in Chrome? Say its name or address.');
  const site = siteFor(target, d);
  if (site?.kind === 'ambiguous') {
    const [a, b] = site.options;
    const turn = ask(`${siteName(a)} or ${siteName(b)}?`);
    return { ...turn, output: { ...turn.output, ambiguousSites: site.options.map((o) => o.url) } };
  }
  const asked = `open ${site?.kind === 'match' ? site.url : target} in chrome`;
  const parsedRaw = parseVoiceMacControl(asked);
  const parsed = site?.kind === 'match' ? { kind: 'browser' as const, browserName: null, url: site.url } : parsedRaw;
  if (!parsed || parsed.kind !== 'browser' || !parsed.url) return ask(`I didn't catch a site in "${quote(target, 60)}". Which site should I open in Chrome? Say its name or address.`);
  const turn = await operatorChromeTurn(asked, { ...parsed, element: null }, d, null);
  return { ...turn, output: { ...turn.output, clarifyReply: reply.kind, answeredClarify: quote(pending.original, 200) } };
}

const GHOST_HANDS_DISPOSITION: Record<GhostHandsTurn['disposition'], VoiceDeviceDisposition> = {
  PROPOSED: 'DEVICE_ACTION_PROPOSED', NEEDS_INFO: 'DEVICE_CLARIFY', DONE: 'DEVICE_ACTION_EXECUTED', FAILED: 'DEVICE_ACTION_FAILED',
  REFUSED: 'DEVICE_ACTION_FAILED', DISABLED: 'DEVICE_LANE_DISABLED', OPENED: 'OPEN_IN_CHROME', READ: 'DEVICE_READ',
};
function ghostHandsVoice(t: GhostHandsTurn): VoiceDeviceTurn {
  return { route: 'ghost-hands', spoken: t.spoken, confirmationRequired: t.confirmationRequired, executed: t.executed, disposition: GHOST_HANDS_DISPOSITION[t.disposition], output: t.output };
}

/**
 * Sol Ghost, "an app is wherever it's open" (ghost-hands-lane.ts): a yes/no to an armed where-open plan, the answer to
 * its "which one?", or a new where-open request. Null otherwise (and always outside Sol Ghost: the lane's own gate).
 */
export async function planGhostHandsVoiceTurn(input: { tenantId: string; conversationId: string; userText: string }, deps: VoiceDeviceLaneDeps = {}): Promise<VoiceDeviceTurn | null> {
  const d = withDefaults(deps);
  const pending = peekPendingDeviceAction(input.tenantId, input.conversationId, d.now());
  if (pending?.kind === 'ghost_hands') {
    const decided = await resolvePendingDeviceTurn({ tenantId: input.tenantId, userId: 'owner', conversationId: input.conversationId, userText: input.userText }, deps);
    if (decided) return decided;
  }
  const answer = d.ghostHandsClarify(input);
  if (answer) return ghostHandsVoice(answer);
  const crm = await d.kingmakerPlan(input);
  if (crm) return ghostHandsVoice(crm);
  const planned = await d.ghostHandsPlan(input);
  return planned ? ghostHandsVoice(planned) : null;
}

/**
 * A browser intent ("open espn.com", "go to example.com", "search Google for X", "open Chrome") when no window is
 * attached: the operator's Chrome opens the screened page. Null when the words are not a browser intent, or when a
 * window is attached (the in-app browser directive stands; the window app's behaviour is unchanged).
 */
export async function planOperatorChromeTurn(
  input: { tenantId: string; userText: string; /** Where a Sol Ghost click proposal is armed (the id this turn answers on). */ conversationId?: string },
  deps: VoiceDeviceLaneDeps = {},
): Promise<VoiceDeviceTurn | null> {
  const d = withDefaults(deps);
  if (d.displayAttached(input.tenantId)) return null;
  if (input.conversationId) {
    // The answer (or correction) to "which site should I open in Chrome?" binds to that question first, before any
    // other lane (the CRM lane, Kingmaker) can read a short reply like "that's not my CRM" as a fresh request.
    const answered = await answerChromeClarify(input.tenantId, input.conversationId, input.userText, d);
    if (answered) return answered;
    const hands = await planGhostHandsVoiceTurn({ tenantId: input.tenantId, conversationId: input.conversationId, userText: input.userText }, deps);
    if (hands) return hands;
  }
  if (parseVoiceWhatsapp(input.userText)) return null;
  const entity = await entityOpenTurn(input.userText, d, input.conversationId ? { tenantId: input.tenantId, conversationId: input.conversationId } : null);
  if (entity) return entity;
  const parsed = parseVoiceMacControl(input.userText);
  if (!parsed || parsed.kind !== 'browser') {
    // "Open Run and Inc. org." (STT for ronininc.org): an open-verb whose object is no app but sounds like a site this
    // Mac is signed into (or a known one) opens it in Chrome; two close ones → one short question.
    if (parsed) return null;
    const m = stripLead(input.userText).match(/^(?:open(?: up)?|launch|pull up|bring up|go to|visit)\s+(.+)$/i);
    if (!m || m[1].split(/\s+/).length > 6) return null;
    const site = resolveSpokenSite(m[1], { ...(d.signedInHosts ? { signedInHosts: d.signedInHosts } : {}) });
    if (!site) return null;
    const ids = input.conversationId ? { tenantId: input.tenantId, conversationId: input.conversationId } : null;
    if (site.kind === 'ambiguous') return askWhichOf(site, input.userText, d, ids, { opener: 'chrome', browserName: null, clickOrTypeRefused: false });
    return operatorChromeTurn(`open ${site.url} in chrome`, { kind: 'browser', browserName: null, url: site.url }, d, ids);
  }
  // "open my CRM" on a device with no CRM (SOLOMON_CRM_DEFAULT=none): the offer, not "which site?".
  const noCrm = noCrmAnswer(input.userText);
  if (noCrm) return { route: 'ghost-hands', spoken: noCrm, confirmationRequired: false, executed: false, disposition: 'DEVICE_READ', output: { noCrm: true } };
  return operatorChromeTurn(input.userText, parsed, d, input.conversationId ? { tenantId: input.tenantId, conversationId: input.conversationId } : null);
}

function proposeMacControl(tenantId: string, conversationId: string, text: string, parsed: Extract<ParsedVoiceMacControl, { kind: 'mac_app' }>, d: Required<VoiceDeviceLaneDeps>): VoiceDeviceTurn {
  const { app, element } = parsed;
  if (!d.macControlEnabled()) {
    return {
      route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_LANE_DISABLED',
      spoken: `Mac control is switched off, so I haven't touched ${app}. To turn it on, set SOLOMON_DEVICE_MAC_CONTROL_ENABLED to true and restart Solomon, after the supervised smoke test.`,
      output: { app, element, gate: 'SOLOMON_DEVICE_MAC_CONTROL_ENABLED' },
    };
  }
  if (!d.ghostConfigured()) {
    const peekaboo = macHands() === 'peekaboo';
    return {
      route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_LANE_DISABLED',
      spoken: peekaboo
        ? `Mac control is on, but Hands of Horus isn't installed, so I can't reach ${app}. Install it (brew install openclaw/tap/peekaboo) or point SOLOMON_PEEKABOO_MCP_CMD at it, and give it Accessibility permission. Nothing was done.`
        : `Mac control is on, but the ghost-os control server isn't set up, so I can't reach ${app}. Point SOLOMON_GHOST_MCP_CMD at the ghost-os binary and give it Accessibility permission. Nothing was done.`,
      output: { app, element, gate: peekaboo ? 'SOLOMON_PEEKABOO_MCP_CMD' : 'SOLOMON_GHOST_MCP_CMD' },
    };
  }
  const steps: DeviceAction['steps'] = [
    { kind: 'navigate', describe: `bring ${app} to the front`, target: app },
    { kind: 'read', describe: `inspect the ${app} accessibility tree` },
  ];
  if (element) steps.push({ kind: 'click', describe: `click "${element}" in ${app}`, target: element });
  const action: DeviceAction = { surface: 'mac_app', appTarget: app, intent: text.slice(0, 400), steps };
  // Belt and braces: the parser already routes browsers away; the plan is never armed if one slipped in.
  if (externalBrowserRefused(action)) return browserTurn({ kind: 'browser', browserName: app, url: null });
  const plan = planDeviceAction(action);
  if (plan.verdict === 'REFUSED') {
    return { route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', spoken: plan.narration, output: { app, element, plan } };
  }
  // A money or credential control ("click Buy", "press Pay", "Checkout", "Password", or a fullwidth / zero-width
  // disguise of one) is never armed, so no plain yes can press it. The control surface's hand-off line answers.
  const prohibited = prohibitedLabelStep(action);
  if (prohibited) {
    return { route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', spoken: PROHIBITED_CONTROL_SPOKEN,
      output: { app, element, refused: 'PROHIBITED_CONTROL_LABEL', reasons: prohibited.reasons } };
  }
  const narration = element
    ? `I'll bring ${app} to the front, look at the screen, then click "${quote(element, 80)}". Say yes to go ahead, or no to cancel.`
    : `I'll open ${app} on your Mac and read what's on screen. Nothing gets clicked. Say yes to go ahead, or no to cancel.`;
  armPendingDeviceAction(tenantId, conversationId, {
    kind: 'mac_control', action, app, element, confirmStepIndex: plan.confirmBeforeStep, narration, armedAtMs: d.now(),
  });
  return {
    route: 'mac-control', confirmationRequired: true, executed: false, disposition: 'DEVICE_ACTION_PROPOSED', spoken: narration,
    output: { app, element, action, plan: { verdict: plan.verdict, confirmBeforeStep: plan.confirmBeforeStep, narration: plan.narration }, awaitingConfirm: true },
  };
}

async function executeMacControl(pending: Extract<PendingDeviceAction, { kind: 'mac_control' }>, d: Required<VoiceDeviceLaneDeps>): Promise<VoiceDeviceTurn> {
  const { app, element, action } = pending;
  // Gates are re-checked at execute time — a switch flipped off between propose and yes wins.
  if (!d.macControlEnabled()) {
    return { route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_LANE_DISABLED', spoken: `Mac control was switched off before I could act, so I didn't touch ${app}.`, output: { app, element } };
  }
  // The fence is re-checked at execute time (a window attached, or the hands changed, between propose and yes wins).
  if (externalBrowserRefused(action)) {
    return browserTurn({ kind: 'browser', browserName: app, url: null });
  }
  const confirmStepIndex = pending.confirmStepIndex >= 0 ? pending.confirmStepIndex : undefined;
  const run = await d.runGhost(action, { confirmed: true, confirmStepIndex }, d.ghostSessionFactory ?? undefined);
  const output = { app, element, run: { phase: run.phase, applied: run.applied, appliedDetail: run.appliedDetail ?? null, reason: run.reason, ghostAvailable: run.ghostAvailable, liveEvidence: run.liveEvidence, diff: run.diff } };
  if (!run.ghostAvailable) {
    return { route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', output,
      spoken: `I couldn't reach the Mac control server. ${macHands() === 'peekaboo' ? 'Hands of Horus' : 'ghost-os'} is either not installed or doesn't have Accessibility permission yet. Nothing was done.` };
  }
  if (run.phase === 'COMPLETED') {
    try { d.recordProven(action.intent, action, run); } catch { /* learning is best-effort */ }
    const verified = /^verified:/i.test(run.appliedDetail ?? '');
    const spoken = element
      ? (verified ? `Done. I clicked "${quote(element, 80)}" in ${app}, and I can see the change.` : `Done. I clicked "${quote(element, 80)}" in ${app}. I couldn't independently confirm the result, so take a look at the screen.`)
      : `${app} is open and I've read the screen.`;
    return { route: 'mac-control', confirmationRequired: false, executed: true, disposition: 'DEVICE_ACTION_EXECUTED', spoken, output };
  }
  if (run.phase === 'REFUSED') {
    return { route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', spoken: run.narration, output };
  }
  return { route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', output,
    spoken: `That didn't go through in ${app}${element ? `, so "${quote(element, 80)}" was not clicked` : ''}. ${quote(run.reason, 200)}` };
}

// ── WhatsApp ────────────────────────────────────────────────────────────────────────────────────────
function whatsappNotConnectedSpoken(status: string): string {
  if (status === 'BROWSER_UNAVAILABLE') return "WhatsApp isn't connected because Solomon's browser runtime isn't installed yet. Once it is, open the WhatsApp portal and scan the QR code with your phone.";
  if (status === 'AWAITING_LOGIN') return 'The WhatsApp sign-in window is open but not linked yet. Scan the QR code with your phone, under WhatsApp, Linked devices, then ask me again.';
  return "WhatsApp isn't connected. Open the WhatsApp portal in Solomon and scan the QR code with your phone, under WhatsApp, Linked devices, then ask me again.";
}

/** Resolve a spoken name against the WhatsApp chats Solomon has seen (exact, then word-prefix). */
export function resolveWhatsappChat(spoken: string, known: string[]): { status: 'resolved' | 'ambiguous' | 'unknown'; chatTitle: string; candidates: string[] } {
  const want = spoken.trim().toLowerCase();
  const exact = known.filter((t) => t.trim().toLowerCase() === want);
  if (exact.length >= 1) return { status: 'resolved', chatTitle: exact[0], candidates: exact };
  const esc = want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefix = known.filter((t) => new RegExp(`(?:^|\\s)${esc}(?:\\s|$)`, 'i').test(t));
  if (prefix.length === 1) return { status: 'resolved', chatTitle: prefix[0], candidates: prefix };
  if (prefix.length > 1) return { status: 'ambiguous', chatTitle: spoken, candidates: prefix.slice(0, 5) };
  return { status: 'unknown', chatTitle: spoken, candidates: [] };
}

function proposeWhatsappSend(tenantId: string, conversationId: string, parsedIn: Extract<ParsedVoiceWhatsapp, { kind: 'send' }>, d: Required<VoiceDeviceLaneDeps>): VoiceDeviceTurn {
  let parsed = parsedIn;
  const portal = d.whatsappPortal(tenantId);
  // The WhatsApp app on this Mac is the operator's own: when the web portal is not signed in, it is the way to send.
  const desktop = portal.status === 'LIVE' ? null : d.whatsappDesktop();
  if (portal.status !== 'LIVE' && !desktop) {
    return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_SESSION_REQUIRED',
      spoken: `${whatsappNotConnectedSpoken(portal.status)} I haven't sent anything.`,
      output: { recipient: parsed.recipient, message: parsed.message, portalStatus: portal.status, portalReason: portal.reason } };
  }
  const known = d.whatsappKnownChats(tenantId);
  let recipient = parsed.recipient;
  let message = parsed.message;
  let resolved = resolveWhatsappChat(recipient, known);
  if (parsed.loose) {
    // "whatsapp Sarah Chen running late": the first-token guess may split a multi-word chat name. Prefer
    // the LONGEST leading run of words that names exactly one known chat, keeping the name out of the body.
    const words = `${parsed.recipient} ${parsed.message}`.split(/\s+/).filter(Boolean);
    for (let n = Math.min(words.length - 1, 4); n >= 2; n -= 1) {
      const r = resolveWhatsappChat(words.slice(0, n).join(' '), known);
      if (r.status === 'resolved') { recipient = words.slice(0, n).join(' '); message = words.slice(n).join(' '); resolved = r; break; }
    }
  }
  parsed = { ...parsed, recipient, message };
  if (resolved.status === 'ambiguous') {
    return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_CLARIFY',
      spoken: `I see more than one WhatsApp chat for ${parsed.recipient}: ${resolved.candidates.join(', ')}. Which one should get it?`,
      output: { recipient: parsed.recipient, candidates: resolved.candidates, message: parsed.message } };
  }
  if (!d.sendEnabled()) {
    return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_LANE_DISABLED',
      spoken: `Live sending is switched off, so I won't send this WhatsApp to ${resolved.chatTitle}: "${quote(parsed.message)}". To allow sends, set SOLOMON_DEVICE_SEND_ENABLED to true after the supervised smoke test.`,
      output: { chatTitle: resolved.chatTitle, message: parsed.message, gate: 'SOLOMON_DEVICE_SEND_ENABLED' } };
  }
  const who = resolved.status === 'resolved' ? resolved.chatTitle : `the chat named "${resolved.chatTitle}"`;
  const narration = `I'll send a WhatsApp to ${who}: "${quote(parsed.message, 400)}". Say yes to send it, or no to cancel.`;
  armPendingDeviceAction(tenantId, conversationId, { kind: 'whatsapp_send', chatTitle: resolved.chatTitle, message: parsed.message, account: portal.account, narration, armedAtMs: d.now(), transport: desktop ? 'desktop' : 'web' });
  return { route: 'whatsapp', confirmationRequired: true, executed: false, disposition: 'DEVICE_ACTION_PROPOSED', spoken: narration,
    output: { chatTitle: resolved.chatTitle, message: parsed.message, recipientResolution: resolved.status, awaitingConfirm: true } };
}

function speakWhatsappFailure(reason: string, chatTitle: string): string {
  if (/no chat titled/i.test(reason)) return `I couldn't find a WhatsApp chat named ${chatTitle}, so nothing was sent. Say the name exactly as it appears in WhatsApp.`;
  if (/SEND_UNVERIFIED/i.test(reason)) return `I pressed send to ${chatTitle}, but I couldn't see the message land. Check the chat in the WhatsApp window before trying again.`;
  if (/session|sign in|signed|QR|portal/i.test(reason)) return `${whatsappNotConnectedSpoken('NONE')} Nothing was sent.`;
  return `The WhatsApp message to ${chatTitle} didn't go through: ${quote(reason, 200)} Nothing was confirmed sent.`;
}

async function executeWhatsappSend(tenantId: string, userId: string, pending: Extract<PendingDeviceAction, { kind: 'whatsapp_send' }>, d: Required<VoiceDeviceLaneDeps>): Promise<VoiceDeviceTurn> {
  const { chatTitle, message, account } = pending;
  const base = { chatTitle, message };
  if (!d.sendEnabled()) {
    return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_LANE_DISABLED', spoken: `Live sending was switched off before I could send, so nothing went to ${chatTitle}.`, output: base };
  }
  if (pending.transport === 'desktop') {
    const viaApp = await d.whatsappDesktopSend({ chatTitle, message });
    if (!viaApp.applied) {
      return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', spoken: speakWhatsappFailure(viaApp.reason, chatTitle), output: { ...base, transport: 'desktop', reason: viaApp.reason } };
    }
    try { d.whatsappRecordSent(tenantId, chatTitle, message); } catch { /* the ledger never un-sends a message */ }
    return { route: 'whatsapp', confirmationRequired: false, executed: true, disposition: 'DEVICE_ACTION_EXECUTED', spoken: `Sent. Your WhatsApp to ${chatTitle} is in the chat.`, output: { ...base, transport: 'desktop', reason: viaApp.reason } };
  }
  const live = await d.whatsappEnsureLive(tenantId, account);
  if (!live.ok) {
    return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_SESSION_REQUIRED', spoken: `${whatsappNotConnectedSpoken('NONE')} Nothing was sent.`, output: { ...base, reason: live.reason } };
  }
  const sent = await d.whatsappSend({ tenantId, userId, account, chatTitle, message });
  if (!sent.applied) {
    return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', spoken: speakWhatsappFailure(sent.reason, chatTitle), output: { ...base, reason: sent.reason } };
  }
  try { d.whatsappRecordSent(tenantId, chatTitle, message); } catch { /* the ledger never un-sends a message */ }
  return { route: 'whatsapp', confirmationRequired: false, executed: true, disposition: 'DEVICE_ACTION_EXECUTED', spoken: `Sent. Your WhatsApp to ${chatTitle} is in the chat.`, output: { ...base, reason: sent.reason } };
}

async function readWhatsapp(tenantId: string, d: Required<VoiceDeviceLaneDeps>): Promise<VoiceDeviceTurn> {
  const portal = d.whatsappPortal(tenantId);
  if (portal.status !== 'LIVE') {
    return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_SESSION_REQUIRED', spoken: whatsappNotConnectedSpoken(portal.status), output: { portalStatus: portal.status, portalReason: portal.reason } };
  }
  const read = await d.whatsappReadUnread(tenantId, portal.account);
  if (!read.ok) {
    return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED',
      spoken: `I couldn't read your WhatsApp chat list just now. ${/DOM_DRIFT/i.test(read.reason) ? 'The WhatsApp page layout looks different than expected.' : 'The WhatsApp window may still be loading.'} Try again in a moment.`,
      output: { reason: read.reason } };
  }
  const chats = read.chats;
  if (chats.length === 0) {
    return { route: 'whatsapp', confirmationRequired: false, executed: true, disposition: 'DEVICE_READ', spoken: 'No unread WhatsApp messages.', output: { unread: [] } };
  }
  const total = chats.reduce((n, c) => n + c.unreadCount, 0);
  const lines = chats.slice(0, 5).map((c) => {
    const who = c.isGroup ? `${c.sender ?? 'someone'} in ${c.title}` : c.title;
    const body = c.isGroup && c.sender ? c.preview.replace(/^[^:]{1,60}:\s+/, '') : c.preview;
    return `${who}: "${quote(body, 120)}"`;
  });
  const more = chats.length > 5 ? ` And ${chats.length - 5} more chats.` : '';
  const spoken = `You have ${total} unread WhatsApp message${total === 1 ? '' : 's'} in ${chats.length} chat${chats.length === 1 ? '' : 's'}. ${lines.join('. ')}.${more}`;
  return { route: 'whatsapp', confirmationRequired: false, executed: true, disposition: 'DEVICE_READ', spoken, output: { unread: chats } };
}

// ── Entry points used by the conversation route ─────────────────────────────────────────────────────

/**
 * The operator's reply to a PENDING device proposal on this conversation. yes → execute once (atomic
 * claim), no → cancel. Any other turn drops the stale proposal and returns null so normal routing
 * (including a NEW device intent) handles it. Returns null when nothing is pending.
 */
export async function resolvePendingDeviceTurn(
  input: { tenantId: string; userId: string; conversationId: string; userText: string },
  deps: VoiceDeviceLaneDeps = {},
): Promise<VoiceDeviceTurn | null> {
  const d = withDefaults(deps);
  const pending = peekPendingDeviceAction(input.tenantId, input.conversationId, d.now());
  if (!pending) return null;
  const route: VoiceDeviceRoute = pending.kind === 'mac_control' ? 'mac-control' : pending.kind === 'ghost_hands' ? 'ghost-hands' : 'whatsapp';
  if (isDeviceDecline(input.userText)) {
    clearPendingDeviceAction(input.tenantId, input.conversationId);
    return { route, confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_CANCELLED',
      spoken: pending.kind === 'mac_control' ? `Cancelled. I didn't touch ${pending.app}.`
        : pending.kind === 'ghost_hands' ? `Cancelled. Nothing was done on ${pending.plan.serviceName}.`
          : `Cancelled. Nothing was sent to ${pending.chatTitle}.`,
      output: { cancelled: true } };
  }
  if (!isDeviceConfirmation(input.userText)) {
    clearPendingDeviceAction(input.tenantId, input.conversationId);
    return null;
  }
  const claimed = takePendingDeviceAction(input.tenantId, input.conversationId, d.now());
  if (!claimed) return null;
  try {
    if (claimed.kind === 'ghost_hands') {
      const run = await d.ghostHandsExecute(claimed.plan);
      // A morning-batch send offers the next batch control in the same reply: that proposal is armed and awaits a yes.
      const next = peekPendingDeviceAction(input.tenantId, input.conversationId, d.now())?.kind === 'ghost_hands';
      return { route, confirmationRequired: next, executed: run.ok, disposition: run.ok ? 'DEVICE_ACTION_EXECUTED' : 'DEVICE_ACTION_FAILED', spoken: run.spoken,
        output: { plan: claimed.plan.id, origin: claimed.plan.origin, phase: run.phase, commitsLanded: run.commitsLanded, detail: run.detail.slice(0, 300) } };
    }
    return claimed.kind === 'mac_control' ? await executeMacControl(claimed, d) : await executeWhatsappSend(input.tenantId, input.userId, claimed, d);
  } catch (error) {
    return { route, confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED',
      spoken: `That didn't go through: ${quote(error instanceof Error ? error.message : String(error), 160)}. Nothing was confirmed.`, output: { error: String(error) } };
  }
}

/**
 * A NEW device intent in this turn. Returns a proposal (armed, nothing executed), an honest gate
 * narration, an in-app-browser directive, or a WhatsApp read — or null when the turn is not a device
 * intent (normal routing continues).
 */
export async function planVoiceDeviceTurn(
  input: { tenantId: string; userId: string; conversationId: string; userText: string },
  deps: VoiceDeviceLaneDeps = {},
): Promise<VoiceDeviceTurn | null> {
  const d = withDefaults(deps);
  const wa = parseVoiceWhatsapp(input.userText) ?? (d.defaultMessengerWhatsapp() ? parseBareMessengerSend(input.userText) : null);
  if (wa) {
    try {
      return wa.kind === 'read' ? await readWhatsapp(input.tenantId, d) : proposeWhatsappSend(input.tenantId, input.conversationId, wa, d);
    } catch (error) {
      return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED',
        spoken: `I couldn't reach WhatsApp just now: ${quote(error instanceof Error ? error.message : String(error), 160)}. Nothing was sent.`, output: { error: String(error) } };
    }
  }
  if (!d.displayAttached(input.tenantId)) {
    const hands = await planGhostHandsVoiceTurn({ tenantId: input.tenantId, conversationId: input.conversationId, userText: input.userText }, deps);
    if (hands) return hands;
  }
  const mac = parseVoiceMacControl(input.userText);
  if (!mac) return null;
  // Headless, the operator's Chrome is the browser; with a window attached the in-app directive is unchanged.
  if (mac.kind === 'browser') return d.displayAttached(input.tenantId) ? browserTurn(mac) : operatorChromeTurn(input.userText, mac, d, { tenantId: input.tenantId, conversationId: input.conversationId });
  return proposeMacControl(input.tenantId, input.conversationId, input.userText, mac, d);
}

/** Pure detection (no arming, no I/O): would this turn be handled by the voice device lane? */
export function isVoiceDeviceIntent(text: string): boolean {
  return parseVoiceWhatsapp(text) !== null || parseVoiceMacControl(text) !== null
    || (operatorChromeDriveEnabled() && (isGhostHandsIntent(text) || ['run', 'night'].includes(parseKingmakerIntent(text)?.kind ?? '')))
    || (parseBareMessengerSend(text) !== null && defaultMessengerIsWhatsapp());
}
