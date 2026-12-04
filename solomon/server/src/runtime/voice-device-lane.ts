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
//   • WhatsApp send: SOLOMON_DEVICE_SEND_ENABLED (the same live-send switch the ack release honours) +
//     a LIVE WhatsApp portal session (QR scanned once in the governed window).
//
// Parsing is deliberately STRICT (a leading control verb + a known Mac app, or the word "WhatsApp"), so
// ordinary questions ("show me cameras in Phoenix") never become device actions.

import type { DeviceAction } from './device-action-governance.js';
import { planDeviceAction } from './device-action-governance.js';
import type { DeviceRunState } from './device-action-executor.js';
import { macControlEnabled, isExternalBrowserApp, actionTargetsExternalBrowser } from './mac-control-intent.js';
import { runGhostControlAction, type GhostSessionFactory } from './ghost-control-actuator.js';
import { resolveGhostControlCommand } from './ghost-control-mcp-client.js';
import { recordProvenMacAction } from './mac-control-recipe.js';
import { isAffirmation, unwrapQuotedReply } from './pending-production.js';
import { armPendingDeviceAction, peekPendingDeviceAction, takePendingDeviceAction, clearPendingDeviceAction, type PendingDeviceAction } from './pending-device-action.js';
import { deviceCommsSendEnabled } from './device-comms-send.js';
import { whatsappPortalSessionState } from './whatsapp-inbound-watcher.js';
import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { driveGovernedWrite, ensureLivePortalContext, readThroughLivePortalPage } from './governed-browser-write-runtime.js';
import { extractChatRowsFromHtml, parseUnreadChatRows, readWhatsappChatListHtml, type WhatsappUnreadChat } from './whatsapp-web-dom.js';
import { appendCommsEvent, listRecentCommsEvents } from './comms-ledger.js';

// ── Result shape (the conversation route turns this into turn data; Kokoro speaks `spoken`) ─────────
export type VoiceDeviceRoute = 'mac-control' | 'whatsapp' | 'in-app-browser';
export type VoiceDeviceDisposition =
  | 'DEVICE_ACTION_PROPOSED' | 'DEVICE_ACTION_EXECUTED' | 'DEVICE_ACTION_FAILED' | 'DEVICE_ACTION_CANCELLED'
  | 'DEVICE_LANE_DISABLED' | 'DEVICE_SESSION_REQUIRED' | 'DEVICE_CLARIFY' | 'DEVICE_READ' | 'IN_APP_BROWSER';

export interface VoiceDeviceTurn {
  route: VoiceDeviceRoute;
  spoken: string;
  confirmationRequired: boolean;
  executed: boolean;
  disposition: VoiceDeviceDisposition;
  output: Record<string, unknown>;
  /** Directive for the desktop UI: open this URL inside Solomon's in-app browser (never an external app). */
  liveWebBrowse?: { url: string | null };
}

// ── Parsing ─────────────────────────────────────────────────────────────────────────────────────────
const LEAD_RX = /^(?:(?:hey|ok(?:ay)?)\s+)?(?:solomon[,\s]+)?(?:(?:please|can you|could you|would you|will you|go ahead and|i want you to|i need you to)\s+)*/i;
function stripLead(text: string): string {
  return unwrapQuotedReply(text).replace(LEAD_RX, '').replace(/[\s.!?]+$/, '').trim();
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
  | { kind: 'browser'; browserName: string | null; url: string | null };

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
    return { kind: 'browser', browserName: browserNamed && isExternalBrowserApp(appWords) ? appWords : null, url };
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
  now?: () => number;
}

const defaultDeps: Required<VoiceDeviceLaneDeps> = {
  macControlEnabled: () => macControlEnabled(),
  ghostConfigured: () => resolveGhostControlCommand() !== null,
  ghostSessionFactory: undefined as unknown as GhostSessionFactory,
  runGhost: runGhostControlAction,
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
  now: () => Date.now(),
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
    return {
      route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_LANE_DISABLED',
      spoken: `Mac control is on, but the ghost-os control server isn't set up, so I can't reach ${app}. Point SOLOMON_GHOST_MCP_CMD at the ghost-os binary and give it Accessibility permission. Nothing was done.`,
      output: { app, element, gate: 'SOLOMON_GHOST_MCP_CMD' },
    };
  }
  const steps: DeviceAction['steps'] = [
    { kind: 'navigate', describe: `bring ${app} to the front`, target: app },
    { kind: 'read', describe: `inspect the ${app} accessibility tree` },
  ];
  if (element) steps.push({ kind: 'click', describe: `click "${element}" in ${app}`, target: element });
  const action: DeviceAction = { surface: 'mac_app', appTarget: app, intent: text.slice(0, 400), steps };
  // Belt and braces: the parser already routes browsers away; the plan is never armed if one slipped in.
  if (actionTargetsExternalBrowser(action)) return browserTurn({ kind: 'browser', browserName: app, url: null });
  const plan = planDeviceAction(action);
  if (plan.verdict === 'REFUSED') {
    return { route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', spoken: plan.narration, output: { app, element, plan } };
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
  if (actionTargetsExternalBrowser(action)) {
    return browserTurn({ kind: 'browser', browserName: app, url: null });
  }
  const confirmStepIndex = pending.confirmStepIndex >= 0 ? pending.confirmStepIndex : undefined;
  const run = await d.runGhost(action, { confirmed: true, confirmStepIndex }, d.ghostSessionFactory ?? undefined);
  const output = { app, element, run: { phase: run.phase, applied: run.applied, appliedDetail: run.appliedDetail ?? null, reason: run.reason, ghostAvailable: run.ghostAvailable, liveEvidence: run.liveEvidence, diff: run.diff } };
  if (!run.ghostAvailable) {
    return { route: 'mac-control', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED', output,
      spoken: `I couldn't reach the Mac control server. ghost-os is either not installed or doesn't have Accessibility permission yet. Nothing was done.` };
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
  if (portal.status !== 'LIVE') {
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
  armPendingDeviceAction(tenantId, conversationId, { kind: 'whatsapp_send', chatTitle: resolved.chatTitle, message: parsed.message, account: portal.account, narration, armedAtMs: d.now() });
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
  const route: VoiceDeviceRoute = pending.kind === 'mac_control' ? 'mac-control' : 'whatsapp';
  if (isDeviceDecline(input.userText)) {
    clearPendingDeviceAction(input.tenantId, input.conversationId);
    return { route, confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_CANCELLED',
      spoken: pending.kind === 'mac_control' ? `Cancelled. I didn't touch ${pending.app}.` : `Cancelled. Nothing was sent to ${pending.chatTitle}.`, output: { cancelled: true } };
  }
  if (!isDeviceConfirmation(input.userText)) {
    clearPendingDeviceAction(input.tenantId, input.conversationId);
    return null;
  }
  const claimed = takePendingDeviceAction(input.tenantId, input.conversationId, d.now());
  if (!claimed) return null;
  try {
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
  const wa = parseVoiceWhatsapp(input.userText);
  if (wa) {
    try {
      return wa.kind === 'read' ? await readWhatsapp(input.tenantId, d) : proposeWhatsappSend(input.tenantId, input.conversationId, wa, d);
    } catch (error) {
      return { route: 'whatsapp', confirmationRequired: false, executed: false, disposition: 'DEVICE_ACTION_FAILED',
        spoken: `I couldn't reach WhatsApp just now: ${quote(error instanceof Error ? error.message : String(error), 160)}. Nothing was sent.`, output: { error: String(error) } };
    }
  }
  const mac = parseVoiceMacControl(input.userText);
  if (!mac) return null;
  if (mac.kind === 'browser') return browserTurn(mac);
  return proposeMacControl(input.tenantId, input.conversationId, input.userText, mac, d);
}

/** Pure detection (no arming, no I/O): would this turn be handled by the voice device lane? */
export function isVoiceDeviceIntent(text: string): boolean {
  return parseVoiceWhatsapp(text) !== null || parseVoiceMacControl(text) !== null;
}
