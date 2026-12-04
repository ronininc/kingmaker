// GHOST HANDS LANE — "an app is wherever it's open", by voice, in Sol Ghost (operator 2026-10-08: "if i say 'hey ghost
// mute my groupchat on discord' that it finds where its open and does so, this counts as a chrome manipulation and not
// a discord one"). One resolver (where-open.ts), one page planner (the recipes below: data, not a branch per app), one
// governed executor (chrome-page-hands.ts in his Chrome; the mac_app hands for a native app). The CRM's machines
// (crm-machine-catalog.ts, kingmaker-by-hands.ts) ride the SAME resolver, planner and executor.
//
// A turn here:
//   1. parse the words (strict: a verb + a known service, or "click <label> on <service>");
//   2. find where the service is open; reading it is benign — his tab brought forward only when it already shows
//      what we act on, otherwise the section is read in a NEW window that is closed again (his tabs are never
//      navigated away: a Discord tab in a voice call would drop the call);
//   3. the targets the recipe needs (Discord's group chats) come from what the page shows: none → said so; exactly
//      one → used; several → NEEDS_INFO ("Which group chat: A or B?") and the next answer picks one;
//   4. PROPOSE: the exact flow is read back and armed as ONE pending action; nothing on the page changed;
//   5. his spoken yes runs it: each click is its own gated commit (confirmStepIndex), in order, the first that does not
//      land stops the rest. "No" cancels; anything else drops it.
// Never: typing a password, acting on a sign-in page, a key chord, Chrome's own UI.
import { randomBytes } from 'node:crypto';
import type { DeviceAction, DeviceActionStep } from './device-action-governance.js';
import { planDeviceAction } from './device-action-governance.js';
import { operatorChromeDriveEnabled } from './operator-chrome-fence.js';
import { macControlEnabled } from './mac-control-intent.js';
import { macHandsConfigured, runMacHandsAction, type MacHandsRunner } from './mac-hands.js';
import { prohibitedLabelStep } from './ghost-control-actuator.js';
import { PROHIBITED_CONTROL_SPOKEN } from './control-surface/authority/prohibited-control-label.js';
import { armPendingDeviceAction } from './pending-device-action.js';
import { unwrapQuotedReply } from './pending-production.js';
import { normalizeTenantId } from './tenant-context.js';
import { resolveAssistantIdentity } from './assistant-identity.js';
import { chromeByHandsDeps, withChromeTab, type ChromeByHandsDeps, type ChromeTabRef, type OcrLine } from './chrome-by-hands.js';
import { ChromePageSession, runChromePageAction, runConfirmedFlow, type ChromePageRead } from './chrome-page-hands.js';
import { noCrmAnswer } from './home-crm.js';
import { webServices, findWebService, resolveWhereOpen, urlIsService, whereOpenDeps, type WebService, type WhereOpen, type WhereOpenDeps } from './where-open.js';
import type { WebUrlScreen } from './browser-web-bridge.js';

// ── Recipes (data) ───────────────────────────────────────────────────────────────────────────────────

export interface RecipeExtras { duration?: string | null; /** What the target is called when it is not the recipe's own noun (a DM offered as the fallback). */ noun?: string }

/** One thing Ghost knows how to do on a page: which words ask for it, where on the service it happens, the targets
 *  it needs (read from the page), and the governed steps. */
export interface PageRecipe {
  id: string;
  serviceId: string;
  verbRx: RegExp;
  objectRx: RegExp;
  /** The part of the service that shows the targets (a path to be in, and a URL that shows it). */
  section?: { pathRx: RegExp; url: string };
  /** How targets are read off the page: a row whose next line is a subtitle (Discord's "3 Members"). */
  targets?: {
    subtitleRx: RegExp; maxX: number; noun: string; nounPlural: string;
    /** When no subtitled row (a group) is visible: every row of the list under this heading is a candidate. */
    list?: { headingRx: RegExp; navRx: RegExp; noun: string };
  };
  steps(target: string, extras: RecipeExtras): DeviceActionStep[];
  readBack(target: string, extras: RecipeExtras): string;
  done(target: string, extras: RecipeExtras): string;
}

const DISCORD_MUTE_DURATIONS: Record<string, string> = {
  '15m': 'For 15 Minutes', '1h': 'For 1 Hour', '3h': 'For 3 Hours', '8h': 'For 8 Hours', '24h': 'For 24 Hours',
};

/** "for an hour" / "for 15 minutes" / "until tomorrow" → Discord's duration key, or null (until he turns it back on). */
export function parseMuteDuration(raw: string | null | undefined): string | null {
  const t = String(raw ?? '').toLowerCase();
  if (!t || /until\s+(?:i|you)\s+turn|forever|indefinitely|for good/.test(t)) return null;
  if (/\b15\s*min|quarter\s+(?:of\s+an\s+)?hour/.test(t)) return '15m';
  if (/\b(?:an?|one|1)\s*hour\b/.test(t)) return '1h';
  if (/\b(?:three|3)\s*hours?\b/.test(t)) return '3h';
  if (/\b(?:eight|8)\s*hours?\b|tonight|overnight/.test(t)) return '8h';
  if (/\b(?:24|twenty[-\s]?four)\s*hours?\b|a day|tomorrow/.test(t)) return '24h';
  return null;
}

const DISCORD_SECTION = { pathRx: /^\/channels\/@me(?:\/|$)/, url: 'https://discord.com/channels/@me' };
const DISCORD_GROUPS = {
  subtitleRx: /^\d{1,3}\s+members?$/i, maxX: 0.45, noun: 'group chat', nounPlural: 'group chats',
  // Live 2026-10-08 his Direct Messages list showed no "N Members" line at all; Mute Conversation works on any DM, so
  // the conversations themselves are the fallback (never a bare "nothing was done").
  list: { headingRx: /^direct messages\b/i, navRx: /^(?:friends|nitro|shop|message requests|direct messages|find or start a conversation|active now|discord|home|explore|download apps?|quests?)$/i, noun: 'conversation' },
};
const discordNav = (): DeviceActionStep[] => [
  { kind: 'navigate', describe: 'find your Discord window', target: 'Google Chrome' },
  { kind: 'read', describe: 'read your Discord direct messages' },
];

export const PAGE_RECIPES: readonly PageRecipe[] = Object.freeze([
  {
    id: 'discord.mute-conversation', serviceId: 'discord', verbRx: /^(?:mute|silence|shush)$/i,
    objectRx: /\b(?:group\s*chats?|group\s*dms?|gcs?|groups?|chats?|conversations?|dms?|direct\s+messages?)\b/i,
    section: DISCORD_SECTION, targets: DISCORD_GROUPS,
    steps: (target, x) => [
      ...discordNav(),
      { kind: 'click', target: `context:${target}`, describe: `open the menu on "${target}" (right-click)` },
      x.duration
        ? { kind: 'click', target: DISCORD_MUTE_DURATIONS[x.duration]!, describe: `choose Mute Conversation, ${DISCORD_MUTE_DURATIONS[x.duration]!.toLowerCase()}` }
        : { kind: 'click', target: 'Mute Conversation|Mute Group|Mute Channel|Mute @*', describe: 'choose Mute (until you turn it back on)' },
    ],
    readBack: (target, x) => `mute the ${x.noun ?? 'group chat'} "${target}" on Discord ${x.duration ? DISCORD_MUTE_DURATIONS[x.duration]!.toLowerCase() : 'until you turn it back on'}: right-click it in the Direct Messages list, then choose Mute Conversation`,
    done: (target, x) => `I muted "${target}" on Discord ${x.duration ? DISCORD_MUTE_DURATIONS[x.duration]!.toLowerCase() : 'until you turn it back on'}.`,
  },
  {
    id: 'discord.unmute-conversation', serviceId: 'discord', verbRx: /^unmute$/i,
    objectRx: /\b(?:group\s*chats?|group\s*dms?|gcs?|groups?|chats?|conversations?|dms?|direct\s+messages?)\b/i,
    section: DISCORD_SECTION, targets: DISCORD_GROUPS,
    steps: (target) => [
      ...discordNav(),
      { kind: 'click', target: `context:${target}`, describe: `open the menu on "${target}" (right-click)` },
      { kind: 'click', target: 'Unmute Conversation|Unmute Group|Unmute Channel', describe: 'choose Unmute Conversation' },
    ],
    readBack: (target, x) => `unmute the ${x.noun ?? 'group chat'} "${target}" on Discord: right-click it in the Direct Messages list, then choose Unmute Conversation`,
    done: (target) => `I unmuted "${target}" on Discord.`,
  },
]);

/** The generic page click any service gets ("click Compose on Gmail"). */
function clickRecipe(service: WebService): PageRecipe {
  return {
    id: `${service.id}.click`, serviceId: service.id, verbRx: /^(?:click|press|tap|hit)$/i, objectRx: /.+/,
    steps: (label) => [
      { kind: 'navigate', describe: `find your ${service.name} window`, target: 'Google Chrome' },
      { kind: 'read', describe: `read your ${service.name} page` },
      { kind: 'click', target: label, describe: `click "${label}" on your ${service.name} page` },
    ],
    readBack: (label) => `click "${label}" on your ${service.name} page`,
    done: (label) => `I clicked "${label}" on your ${service.name} page.`,
  };
}

// ── Parsing ──────────────────────────────────────────────────────────────────────────────────────────

const COURTESY_LEAD = /^(?:(?:please|can you|could you|would you|will you|go ahead and|i want you to|i need you to)\s+)+/i;
/** The names it answers to: its current name (the wake phrase IS the name — "Hey Kingmaker"), plus the names it had. */
function wakeNamesRx(): RegExp {
  const current = resolveAssistantIdentity().name.toLowerCase().replace(/[^a-z0-9]/g, '');
  // A spoken one-word name may arrive split ("king maker"): allow a space between any two letters of it.
  const spoken = current ? current.split('').map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s?') : '';
  const names = ['(?:sol\\s+)?ghost', 'solomon', 'kingmaker', 'king\\s+maker', ...(spoken ? [spoken] : [])];
  return new RegExp(`^(?:(?:hey|ok(?:ay)?|yo|hi)\\s+)?(?:${names.join('|')})[,.!\\s]+`, 'i');
}
export function stripGhostLead(text: string): string {
  let t = unwrapQuotedReply(text).replace(/[\s.!?]+$/, '').trim();
  const wake = wakeNamesRx();
  for (let i = 0; i < 3; i += 1) { const next = t.replace(wake, '').replace(COURTESY_LEAD, '').trim(); if (next === t) break; t = next; }
  return t;
}

export type GhostHandsIntent =
  | { kind: 'recipe'; service: WebService; recipe: PageRecipe; object: string; nameHint: string | null; extras: RecipeExtras }
  | { kind: 'click'; service: WebService; label: string }
  | { kind: 'open'; service: WebService };

const SERVICE_TAIL = '(?:on|in|inside|over on|through)\\s+(?:my\\s+|the\\s+|our\\s+)?([a-z0-9 .\'’]+?)';

/**
 * Strict parse: "mute my group chat on discord [for an hour]", "unmute the Ronin Crew chat on discord",
 * "click Compose on gmail", "open my discord". Only a KNOWN web service (where-open.ts) is claimed here; everything
 * else (Notes, a domain, "mute the sound") stays with the lanes that own it. Pure.
 */
export function parseGhostHandsIntent(raw: string): GhostHandsIntent | null {
  const text = stripGhostLead(raw);
  if (!text) return null;
  const verbObject = text.match(new RegExp(`^(un\\s*mute|mute|silence|shush)\\s+(.+?)\\s+${SERVICE_TAIL}(?:\\s+((?:for|until)\\s+.+))?$`, 'i'));
  if (verbObject) {
    const verb = verbObject[1]!.replace(/\s+/g, '').toLowerCase();
    const service = findWebService(verbObject[3]!);
    if (!service) return null;
    const object = verbObject[2]!.trim();
    const recipe = PAGE_RECIPES.find((r) => r.serviceId === service.id && r.verbRx.test(verb) && r.objectRx.test(object));
    if (!recipe) return null;
    const nameHint = object.replace(/^(?:my|the|our|that|this)\s+/i, '').replace(recipe.objectRx, ' ').replace(/\b(?:my|the|our|that|this|one|with|named|called)\b/gi, ' ').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
    return { kind: 'recipe', service, recipe, object, nameHint: nameHint.length >= 2 ? nameHint : null, extras: { duration: recipe.id.endsWith('mute-conversation') ? parseMuteDuration(verbObject[4]) : null } };
  }
  const click = text.match(new RegExp(`^(?:click|press|tap|hit)\\s+(?:on\\s+)?(?:the\\s+)?["“]?(.+?)["”]?(?:\\s+(?:button|link|tab))?\\s+${SERVICE_TAIL}$`, 'i'));
  if (click) {
    const service = findWebService(click[2]!);
    const label = click[1]!.trim();
    if (!service || !label || label.split(/\s+/).length > 6) return null;
    return { kind: 'click', service, label };
  }
  const open = text.match(/^(?:open|bring up|pull up|go to|switch to|show me)\s+(?:my\s+|the\s+)?(.+)$/i);
  if (open) {
    const service = findWebService(open[1]!);
    // A domain ("open discord.com") is the screened Chrome opener's (voice-device-lane); a bare service name is here.
    if (service && !/\.[a-z]{2,}\b/i.test(open[1]!)) return { kind: 'open', service };
  }
  return null;
}

// ── Plans (what a yes runs) ──────────────────────────────────────────────────────────────────────────

/** Where a plan acts: his tab (brought forward), a NEW window opened for the act and closed after, or a native app. */
export type HandsPlace =
  | { kind: 'tab'; pid: number; windowId: string; tabId: string; url: string; title: string }
  | { kind: 'work'; url: string }
  | { kind: 'native'; app: string };

export interface GhostHandsPlan {
  id: string;
  serviceId: string;
  serviceName: string;
  place: HandsPlace;
  /** The tab must show this exact URL first; only a same-document (hash) change is ever made to his tab. */
  sameDocUrl?: string | null;
  action: DeviceAction;
  readBack: string;
  doneLine: string;
  /** Who made it: the page lane, or the CRM (kingmaker-by-hands.ts) with its own follow-up. */
  origin: 'page' | 'crm-run' | 'crm-batch' | 'crm-night';
  /** Origin-specific payload (the CRM's batch id, machine ids…). */
  meta?: Record<string, unknown>;
}

// ── Dependencies ─────────────────────────────────────────────────────────────────────────────────────

export interface GhostHandsDeps {
  enabled: () => boolean;
  macControl: () => boolean;
  handsConfigured: () => boolean;
  where: WhereOpenDeps;
  chrome: ChromeByHandsDeps;
  page: () => ChromePageSession;
  /** The URL screening a page must pass before Chrome is told to open it. */
  screen: (url: string) => Promise<WebUrlScreen>;
  runNative: MacHandsRunner;
  /** How long an app page gets to render after it loads (Discord paints its lists after load). */
  settleMs: number;
  now: () => number;
}

const defaultDeps = (): GhostHandsDeps => ({
  enabled: () => operatorChromeDriveEnabled(),
  macControl: () => macControlEnabled(),
  handsConfigured: () => macHandsConfigured(),
  where: whereOpenDeps(),
  chrome: chromeByHandsDeps(),
  page: () => new ChromePageSession(),
  screen: async (url) => (await import('./browser-web-bridge.js')).screenWebUrl(url, 'Ghost opens this page in your Chrome to act on it', { allowHttp: false }),
  runNative: runMacHandsAction,
  settleMs: 4000,
  now: () => Date.now(),
});
let override: Partial<GhostHandsDeps> | null = null;
export function ghostHandsDeps(): GhostHandsDeps { return { ...defaultDeps(), ...(override ?? {}) }; }
/** Test seam. Null restores the real Apple events / hands / OCR. */
export function __setGhostHandsForTests(deps: Partial<GhostHandsDeps> | null): void { override = deps; }

// ── Reading a place ──────────────────────────────────────────────────────────────────────────────────

/** Same page, only the #hash differs (an admin console's tab): no reload, nothing else on the page changes. */
export function sameDocumentChange(from: string, to: string): boolean {
  try {
    const a = new URL(from); const b = new URL(to);
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search && a.hash !== b.hash;
  } catch { return false; }
}

export interface PlaceRead { lines: OcrLine[]; url: string; title: string; read: ChromePageRead }

/** In a window WE opened: a same-document (#hash) step to the view an admin console routes by hash. */
async function sameDocumentHop(d: GhostHandsDeps, ref: ChromeTabRef, to: string | null): Promise<void> {
  if (!to) return;
  const info = await d.chrome.apple.tabInfo(ref).catch(() => null);
  if (!info || info.url === to || !sameDocumentChange(info.url, to)) return;
  await d.chrome.apple.navigate(ref, to, 8000);
  if (d.settleMs > 0) await d.chrome.sleep(Math.min(d.settleMs, 2500));
}

/** Pin his tab's window by its (fresh) title. */
async function pinTab(page: ChromePageSession, pid: number, title: string): Promise<number> {
  const wid = await page.pinByTitle(pid, title);
  if (!wid) throw new Error('Hands of Horus could not tell which Chrome window holds that tab, so nothing was done.');
  return wid;
}

/** Open a NEW window holding one tab, pin it (one-time marker title), then point it at the screened URL. */
async function openWorkTab(d: GhostHandsDeps, page: ChromePageSession, pid: number, url: string): Promise<{ ref: ChromeTabRef; windowId: number }> {
  const screened = await d.screen(url);
  if (!screened.ok) throw new Error(`I won't open ${url.replace(/^https?:\/\//, '')}: ${screened.reason}`);
  const marker = `solomon-hands-${randomBytes(8).toString('hex')}`;
  const markerUrl = `data:text/html;charset=utf-8,${encodeURIComponent(`<title>${marker}</title>`)}`;
  const opened = await d.chrome.apple.openReadTab(pid, markerUrl, marker);
  const ref: ChromeTabRef = { pid, windowId: opened.windowId, tabId: opened.tabId };
  try {
    const windowId = await page.pinByTitle(pid, marker);
    if (!windowId) throw new Error('Hands of Horus could not find the Chrome window I opened, so nothing was done.');
    const info = await d.chrome.apple.navigate(ref, screened.url, 20_000);
    if (!info) throw new Error('The Chrome window I opened went away before the page loaded.');
    if (d.settleMs > 0) await d.chrome.sleep(d.settleMs);
    return { ref, windowId };
  } catch (error) {
    await d.chrome.apple.closeTab(ref).catch(() => false);
    throw error;
  }
}

/**
 * Read what a place shows (benign). His tab: brought forward (and, for a same-document hash only, switched), then its
 * window read. Otherwise the URL is read in a NEW window that is closed afterwards. Runs one Chrome job at a time.
 */
export async function readPlace(place: Extract<HandsPlace, { kind: 'tab' | 'work' }>, opts: { sameDocUrl?: string | null } = {}, d: GhostHandsDeps = ghostHandsDeps()): Promise<PlaceRead> {
  return withChromeTab(async () => {
    const page = d.page();
    try {
      if (place.kind === 'tab') {
        const focused = await d.where.apple.focusTab(place.pid, place.windowId, place.tabId);
        if (!focused) throw new Error('That Chrome tab is gone, so nothing was read.');
        let { url, title } = focused;
        if (opts.sameDocUrl && url !== opts.sameDocUrl) {
          if (!sameDocumentChange(url, opts.sameDocUrl)) throw new Error('That would load a different page in your tab, so I left it alone.');
          const info = await d.chrome.apple.navigate({ pid: place.pid, windowId: place.windowId, tabId: place.tabId }, opts.sameDocUrl, 8000);
          if (!info) throw new Error('That Chrome tab is gone, so nothing was read.');
          ({ url, title } = info);
          if (d.settleMs > 0) await d.chrome.sleep(Math.min(d.settleMs, 2500));
        }
        const wid = await pinTab(page, place.pid, title);
        const read = await page.read(place.pid, wid);
        return { lines: read.lines, url, title, read };
      }
      const pids = await d.chrome.apple.visibleChromePids().catch(() => [] as number[]);
      if (pids.length !== 1) throw new Error(pids.length ? 'More than one Google Chrome is running, so I could not tell which one is yours.' : 'Google Chrome is not open on this Mac. Open Chrome and ask again.');
      const work = await openWorkTab(d, page, pids[0]!, place.url);
      try {
        await sameDocumentHop(d, work.ref, opts.sameDocUrl ?? null);
        const read = await page.read(pids[0]!, work.windowId);
        const info = await d.chrome.apple.tabInfo(work.ref).catch(() => null);
        return { lines: read.lines, url: info?.url ?? place.url, title: info?.title ?? '', read };
      } finally {
        await d.chrome.apple.closeTab(work.ref).catch(() => false);
      }
    } finally {
      await page.close().catch(() => undefined);
    }
  });
}

/** Discord-style rows: a line directly above a subtitle line ("3 Members"), in the left list. Pure. */
export function rowsWithSubtitle(lines: OcrLine[], subtitleRx: RegExp, maxX: number): string[] {
  const out: string[] = [];
  for (const sub of lines) {
    if (!subtitleRx.test(sub.text.trim()) || sub.x > maxX) continue;
    const above = lines
      .filter((o) => o !== sub && o.y < sub.y && sub.y - o.y < 0.05 && Math.abs(o.x - sub.x) < 0.03 && !subtitleRx.test(o.text.trim()) && o.text.trim().length >= 2)
      .sort((a, b) => b.y - a.y)[0];
    if (above) {
      const name = above.text.trim().replace(/\s+\d{1,3}$/, '').trim();
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

/**
 * The rows of a list under its heading ("Direct Messages"), in the heading's column: a line just right of the heading's
 * left edge, below it, not a nav label, not a bare count; a line sitting directly under another row (< 0.03 of the
 * window) is that row's subtitle (a status), not a row. Trailing unread counts are dropped. Pure.
 */
export function rowsUnderHeading(lines: OcrLine[], headingRx: RegExp, navRx: RegExp, maxX: number): string[] {
  const head = lines.find((l) => headingRx.test(l.text.trim()) && l.x <= maxX);
  if (!head) return [];
  const column = lines
    .filter((l) => l !== head && l.y > head.y && l.x >= head.x - 0.005 && l.x <= Math.min(maxX, head.x + 0.08))
    .filter((l) => { const t = l.text.trim(); return t.length >= 2 && !/^\d+$/.test(t) && !navRx.test(t); })
    .sort((a, b) => a.y - b.y);
  const out: string[] = [];
  let lastY = -1;
  for (const l of column) {
    const isSubtitle = lastY >= 0 && l.y - lastY < 0.03;
    if (!isSubtitle) {
      const name = l.text.trim().replace(/\s+\d{1,3}$/, '').trim();
      if (name && !out.includes(name)) out.push(name);
      lastY = l.y;
    }
  }
  return out;
}

/** Ordinal / name answer to "Which one: A or B?". Pure. */
export function pickCandidate(answer: string, candidates: string[]): string | null {
  const t = stripGhostLead(answer).toLowerCase().replace(/^(?:the|it'?s|its|i mean|mute|unmute)\s+/g, '').replace(/\s+(?:one|chat|group|group chat)$/, '').trim();
  const ordinals: Record<string, number> = { first: 0, '1': 0, one: 0, '1st': 0, second: 1, '2': 1, two: 1, '2nd': 1, third: 2, '3': 2, three: 2, '3rd': 2, fourth: 3, '4': 3, four: 3, last: candidates.length - 1 };
  const ord = t.replace(/^(?:number|no\.?)\s+/, '');
  if (ord in ordinals && candidates[ordinals[ord]!]) return candidates[ordinals[ord]!]!;
  const f = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const exact = candidates.filter((c) => f(c) === f(t));
  if (exact.length === 1) return exact[0]!;
  const part = candidates.filter((c) => f(c).includes(f(t)) && f(t).length >= 3);
  return part.length === 1 ? part[0]! : null;
}

// ── Turns ────────────────────────────────────────────────────────────────────────────────────────────

export type GhostHandsDisposition = 'PROPOSED' | 'NEEDS_INFO' | 'DONE' | 'FAILED' | 'REFUSED' | 'DISABLED' | 'OPENED' | 'READ';

export interface GhostHandsTurn {
  spoken: string;
  disposition: GhostHandsDisposition;
  confirmationRequired: boolean;
  executed: boolean;
  output: Record<string, unknown>;
}

const turn = (disposition: GhostHandsDisposition, spoken: string, output: Record<string, unknown> = {}, extra: Partial<GhostHandsTurn> = {}): GhostHandsTurn =>
  ({ spoken, disposition, confirmationRequired: false, executed: false, output, ...extra });

interface ClarifyState { intent: Extract<GhostHandsIntent, { kind: 'recipe' }>; place: HandsPlace; candidates: string[]; armedAtMs: number }
const clarifies = new Map<string, ClarifyState>();
const CLARIFY_TTL_MS = 5 * 60_000;
const ckey = (tenantId: string, conversationId: string) => `${normalizeTenantId(tenantId)}␟${conversationId}`;
export function __resetGhostHandsForTests(): void { clarifies.clear(); }

/** Arm the plan as THE pending device action of this conversation (the next plain yes runs it once). */
export function armGhostHandsPlan(tenantId: string, conversationId: string, plan: GhostHandsPlan, now: number): string {
  const narration = `I'll ${plan.readBack}. Say yes to go ahead, or no to cancel.`;
  armPendingDeviceAction(tenantId, conversationId, { kind: 'ghost_hands', plan, narration, armedAtMs: now });
  return narration;
}

function gate(d: GhostHandsDeps): GhostHandsTurn | null {
  if (!d.macControl()) return turn('DISABLED', "Mac control is switched off, so I won't touch your apps. Nothing was done.", { gate: 'SOLOMON_DEVICE_MAC_CONTROL_ENABLED' });
  if (!d.handsConfigured()) return turn('DISABLED', "Hands of Horus isn't set up, so I can't act in your apps. Nothing was done.", { gate: 'SOLOMON_PEEKABOO_MCP_CMD' });
  return null;
}

/** Build the plan for one target and arm it, after the fences say yes. */
function proposeRecipe(tenantId: string, conversationId: string, intent: Extract<GhostHandsIntent, { kind: 'recipe' }> | { kind: 'click'; service: WebService; recipe: PageRecipe; extras: RecipeExtras }, place: HandsPlace, target: string, d: GhostHandsDeps): GhostHandsTurn {
  const recipe = intent.recipe;
  const steps = recipe.steps(target, intent.extras);
  const action: DeviceAction = { surface: 'mac_app', appTarget: place.kind === 'native' ? place.app : 'Google Chrome', intent: recipe.readBack(target, intent.extras).slice(0, 400), steps: place.kind === 'native' ? steps.map((s) => (s.kind === 'navigate' ? { ...s, target: place.app, describe: `bring ${place.app} to the front` } : s)) : steps };
  const prohibited = prohibitedLabelStep(action);
  if (prohibited) return turn('REFUSED', PROHIBITED_CONTROL_SPOKEN, { refused: 'PROHIBITED_CONTROL_LABEL', reasons: prohibited.reasons });
  const plan = planDeviceAction(action);
  if (plan.verdict === 'REFUSED') return turn('REFUSED', plan.narration, { plan });
  const where = place.kind === 'native' ? `in the ${place.app} app` : place.kind === 'tab' ? 'in your Chrome tab' : 'in a new Chrome window that I close afterwards';
  const p: GhostHandsPlan = {
    id: `gh_${randomBytes(6).toString('hex')}`, serviceId: intent.service.id, serviceName: intent.service.name, place, action,
    readBack: `${recipe.readBack(target, intent.extras)}, ${where}`, doneLine: recipe.done(target, intent.extras), origin: 'page', meta: { recipe: recipe.id, target },
  };
  const spoken = armGhostHandsPlan(tenantId, conversationId, p, d.now());
  return turn('PROPOSED', spoken, { plan: { id: p.id, recipe: recipe.id, target, place: p.place.kind, steps: action.steps.map((s) => s.describe) } }, { confirmationRequired: true });
}

/** The place a recipe acts in and reads its targets from. */
function placeFor(where: Extract<WhereOpen, { kind: 'tab' }>, recipe: PageRecipe): { act: HandsPlace; read: Extract<HandsPlace, { kind: 'tab' | 'work' }> } {
  const tabPlace: HandsPlace = { kind: 'tab', pid: where.pid, windowId: where.tab.windowId, tabId: where.tab.tabId, url: where.tab.url, title: where.tab.title };
  if (!recipe.section) return { act: tabPlace, read: tabPlace };
  let inSection = false;
  try { inSection = recipe.section.pathRx.test(new URL(where.tab.url).pathname); } catch { /* not a URL */ }
  // His tab shows another part of the app (a Discord voice channel, say): it is never navigated away; the act runs in
  // a NEW window on the section, closed afterwards. Same signed-in Chrome, same account: still where it is open.
  return inSection ? { act: tabPlace, read: tabPlace } : { act: { kind: 'work', url: recipe.section.url }, read: { kind: 'work', url: recipe.section.url } };
}

async function planRecipe(tenantId: string, conversationId: string, intent: Extract<GhostHandsIntent, { kind: 'recipe' }>, d: GhostHandsDeps): Promise<GhostHandsTurn> {
  const recipe = intent.recipe;
  const where = await resolveWhereOpen(intent.service.name, { preferPath: recipe.section?.pathRx }, d.where);
  if (where.kind === 'no-chrome') return turn('FAILED', where.reason, { where: where.kind });
  if (where.kind === 'native') {
    // A native app's own lists are not read here; a named target is proposed as said, otherwise ask for the name.
    if (!intent.nameHint) return turn('NEEDS_INFO', `${intent.service.name} is open as the ${where.app} app. Which ${recipe.targets?.noun ?? 'one'} should I ${recipe.id.includes('unmute') ? 'unmute' : 'mute'}? Say its name.`, { where: 'native', app: where.app });
    return proposeRecipe(tenantId, conversationId, intent, { kind: 'native', app: where.app }, intent.nameHint, d);
  }
  let read: Extract<HandsPlace, { kind: 'tab' | 'work' }>;
  let act: HandsPlace;
  if (where.kind === 'tab') ({ act, read } = placeFor(where, recipe));
  else {
    // Not open: its web app opens in a NEW window through the screened opener; that window is where it is open now.
    if (!where.openUrl) return turn('FAILED', where.reason, { where: where.kind });
    read = { kind: 'work', url: recipe.section?.url ?? where.openUrl };
    act = read;
  }
  if (!recipe.targets) return proposeRecipe(tenantId, conversationId, intent, act, intent.nameHint ?? intent.object, d);
  let seen: PlaceRead;
  try { seen = await readPlace(read, {}, d); } catch (error) {
    return turn('FAILED', `I couldn't read your ${intent.service.name}: ${error instanceof Error ? error.message : String(error)}`, { where: where.kind });
  }
  if (!urlIsService(seen.url, intent.service)) return turn('FAILED', `Chrome ended on ${safeHost(seen.url)}, not ${intent.service.name}. If it asks you to sign in, sign in there yourself; I never type passwords.`, { url: safeHost(seen.url) });
  let candidates = rowsWithSubtitle(seen.lines, recipe.targets.subtitleRx, recipe.targets.maxX);
  if (intent.nameHint) {
    const hint = intent.nameHint.toLowerCase();
    const named = candidates.filter((c) => c.toLowerCase().includes(hint) || hint.includes(c.toLowerCase()));
    if (named.length) candidates = named;
    else if (candidates.length) return turn('NEEDS_INFO', `I don't see a ${recipe.targets.noun} called ${intent.nameHint} on ${intent.service.name}. I see ${spokenList(candidates)}. Which one?`, armClarify(tenantId, conversationId, intent, act, candidates, d));
  }
  if (candidates.length === 0 && recipe.targets.list) {
    // No group visible: offer the conversations themselves (Mute works on any of them).
    const list = recipe.targets.list;
    const asList = { ...intent, extras: { ...intent.extras, noun: list.noun } };
    let rows = rowsUnderHeading(seen.lines, list.headingRx, list.navRx, recipe.targets.maxX);
    if (intent.nameHint) {
      const hint = intent.nameHint.toLowerCase();
      const named = rows.filter((c) => c.toLowerCase().includes(hint) || hint.includes(c.toLowerCase()));
      if (named.length === 1) return proposeRecipe(tenantId, conversationId, asList, act, named[0]!, d);
      if (named.length) rows = named;
    }
    if (rows.length) {
      const shown = rows.slice(0, 6);
      const verb = recipe.id.includes('unmute') ? 'unmute' : 'mute';
      return turn('NEEDS_INFO', `I don't see a ${recipe.targets.noun} in your ${intent.service.name} direct messages. I can ${verb} one of your ${list.noun}s: ${spokenList(shown, 'or')}. Which one?`, armClarify(tenantId, conversationId, asList, act, shown, d));
    }
  }
  if (candidates.length === 0) return turn('FAILED', `I don't see any ${recipe.targets.nounPlural} in your ${intent.service.name} direct messages, so nothing was done.`, { where: where.kind, lines: seen.lines.length });
  if (candidates.length > 1) return turn('NEEDS_INFO', `Which ${recipe.targets.noun}: ${spokenList(candidates, 'or')}?`, armClarify(tenantId, conversationId, intent, act, candidates, d));
  return proposeRecipe(tenantId, conversationId, intent, act, candidates[0]!, d);
}

function armClarify(tenantId: string, conversationId: string, intent: Extract<GhostHandsIntent, { kind: 'recipe' }>, place: HandsPlace, candidates: string[], d: GhostHandsDeps): Record<string, unknown> {
  clarifies.set(ckey(tenantId, conversationId), { intent, place, candidates: candidates.slice(0, 8), armedAtMs: d.now() });
  return { candidates: candidates.slice(0, 8), awaiting: 'choice' };
}

function spokenList(items: string[], joiner = 'and'): string {
  const xs = items.slice(0, 6).map((s) => `"${s}"`);
  if (xs.length <= 1) return xs[0] ?? '';
  return `${xs.slice(0, -1).join(', ')} ${joiner} ${xs[xs.length - 1]}`;
}

function safeHost(url: string): string { try { return new URL(url).hostname; } catch { return 'another page'; } }

async function planOpen(intent: Extract<GhostHandsIntent, { kind: 'open' }>, d: GhostHandsDeps): Promise<GhostHandsTurn> {
  const where = await resolveWhereOpen(intent.service.name, { webOnly: intent.service.nativeApps.length === 0 }, d.where);
  if (where.kind === 'no-chrome') return turn('FAILED', where.reason);
  if (where.kind === 'native') return turn('READ', `${intent.service.name} is open as the ${where.app} app. Say what to do there.`, { where: 'native', app: where.app });
  if (where.kind === 'tab') {
    const focused = await withChromeTab(() => d.where.apple.focusTab(where.pid, where.tab.windowId, where.tab.tabId)).catch(() => null);
    return focused ? turn('OPENED', `Your ${intent.service.name === 'your CRM' ? 'CRM' : intent.service.name} tab is in front in Chrome.`, { where: 'tab' }) : turn('FAILED', 'That Chrome tab went away; nothing was done.');
  }
  if (!where.openUrl) return turn('FAILED', where.reason);
  const screened = await d.screen(where.openUrl);
  if (!screened.ok) return turn('FAILED', `I won't open ${safeHost(where.openUrl)}: ${screened.reason}`);
  try {
    await withChromeTab(async () => {
      const marker = `solomon-open-${randomBytes(6).toString('hex')}`;
      const opened = await d.chrome.apple.openReadTab(where.pid, `data:text/html;charset=utf-8,${encodeURIComponent(`<title>${marker}</title>`)}`, marker);
      await d.chrome.apple.navigate({ pid: where.pid, windowId: opened.windowId, tabId: opened.tabId }, screened.url, 15_000);
    });
  } catch (error) { return turn('FAILED', `Chrome didn't open it: ${error instanceof Error ? error.message : String(error)}`); }
  return turn('OPENED', `${intent.service.name === 'your CRM' ? 'Your CRM' : intent.service.name} wasn't open, so I opened it in a new Chrome window.`, { where: 'opened' });
}

/**
 * A NEW Ghost-hands turn: null when the words are not this lane's, or Sol Ghost is not running (the window app is
 * unchanged). Reading is benign; a click is only ever PROPOSED here.
 */
export async function planGhostHandsTurn(input: { tenantId: string; conversationId: string; userText: string }, deps: Partial<GhostHandsDeps> = {}): Promise<GhostHandsTurn | null> {
  const d = { ...ghostHandsDeps(), ...deps };
  if (!d.enabled()) return null;
  const intent = parseGhostHandsIntent(input.userText);
  if (!intent) {
    // "open my CRM" on a device with no CRM: the honest offer, never a "which site?" loop.
    const offer = noCrmAnswer(input.userText);
    return offer ? turn('READ', offer, { noCrm: true }) : null;
  }
  clarifies.delete(ckey(input.tenantId, input.conversationId));
  const blocked = gate(d);
  if (blocked && intent.kind !== 'open') return blocked;
  try {
    if (intent.kind === 'open') return await planOpen(intent, d);
    if (intent.kind === 'recipe') return await planRecipe(input.tenantId, input.conversationId, intent, d);
    const recipe = clickRecipe(intent.service);
    const where = await resolveWhereOpen(intent.service.name, {}, d.where);
    if (where.kind === 'no-chrome') return turn('FAILED', where.reason);
    if (where.kind === 'not-open') return turn('FAILED', `${intent.service.name} isn't open anywhere I can see. Say "open ${intent.service.name}" first, then tell me what to click.`);
    const place: HandsPlace = where.kind === 'native' ? { kind: 'native', app: where.app } : { kind: 'tab', pid: where.pid, windowId: where.tab.windowId, tabId: where.tab.tabId, url: where.tab.url, title: where.tab.title };
    return proposeRecipe(input.tenantId, input.conversationId, { kind: 'click', service: intent.service, recipe, extras: {} }, place, intent.label, d);
  } catch (error) {
    return turn('FAILED', `That didn't work: ${error instanceof Error ? error.message : String(error)}. Nothing was done.`);
  }
}

/** The answer to a pending "Which one: A or B?" on this conversation, or null (not an answer: the question drops). */
export function resolveGhostHandsClarify(input: { tenantId: string; conversationId: string; userText: string }, deps: Partial<GhostHandsDeps> = {}): GhostHandsTurn | null {
  const d = { ...ghostHandsDeps(), ...deps };
  const k = ckey(input.tenantId, input.conversationId);
  const c = clarifies.get(k);
  if (!c) return null;
  if (d.now() - c.armedAtMs > CLARIFY_TTL_MS) { clarifies.delete(k); return null; }
  if (/^(?:no|nope|cancel|stop|never ?mind|forget it)\b/i.test(stripGhostLead(input.userText))) { clarifies.delete(k); return turn('DONE', 'Okay, nothing was done.', { cancelled: true }); }
  const pick = pickCandidate(input.userText, c.candidates);
  if (!pick) {
    // A new request is not an answer: the question drops and the words route normally.
    if (parseGhostHandsIntent(input.userText) || input.userText.trim().split(/\s+/).length > 6) { clarifies.delete(k); return null; }
    return turn('NEEDS_INFO', `I didn't catch which one. Say ${spokenList(c.candidates, 'or')}.`, { candidates: c.candidates });
  }
  clarifies.delete(k);
  const blocked = gate(d);
  if (blocked) return blocked;
  return proposeRecipe(input.tenantId, input.conversationId, c.intent, c.place, pick, d);
}

export function hasGhostHandsClarify(tenantId: string, conversationId: string): boolean { return clarifies.has(ckey(tenantId, conversationId)); }

// ── Executing a plan (after his yes) ─────────────────────────────────────────────────────────────────

export interface GhostHandsRun { ok: boolean; spoken: string; phase: string; commitsLanded: number; detail: string }

/**
 * Run an armed plan once, after the operator's spoken yes to its read-back. Each click is its own gated commit; the
 * flow stops at the first that does not land. A work window opened for the act is closed again, whatever happened.
 */
export async function executeGhostHandsPlan(plan: GhostHandsPlan, deps: Partial<GhostHandsDeps> = {}): Promise<GhostHandsRun> {
  const d = { ...ghostHandsDeps(), ...deps };
  if (!d.enabled()) return { ok: false, spoken: "I'm not running as Kingmaker any more, so I didn't touch your Chrome.", phase: 'REFUSED', commitsLanded: 0, detail: 'not headless' };
  const blocked = gate(d);
  if (blocked) return { ok: false, spoken: blocked.spoken, phase: 'DISABLED', commitsLanded: 0, detail: 'gate' };
  const finish = (state: { phase: string; reason: string; appliedDetail?: string; commitsLanded: number; ghostAvailable: boolean }, total: number): GhostHandsRun => {
    if (!state.ghostAvailable) return { ok: false, spoken: "I couldn't reach Hands of Horus (is it installed, with Accessibility permission?). Nothing was done.", phase: state.phase, commitsLanded: 0, detail: state.reason };
    if (state.phase === 'COMPLETED') {
      const unverified = !/^verified:/i.test(state.appliedDetail ?? '');
      return { ok: true, spoken: `Done. ${plan.doneLine}${unverified ? " I couldn't independently confirm it, so take a look." : ''}`, phase: state.phase, commitsLanded: state.commitsLanded, detail: state.appliedDetail ?? '' };
    }
    const partial = state.commitsLanded > 0 ? ` I got ${state.commitsLanded} of ${total} steps in, then stopped.` : ' Nothing was pressed.';
    return { ok: false, spoken: `That didn't go through.${partial} ${cleanReason(state.reason)}`.trim(), phase: state.phase, commitsLanded: state.commitsLanded, detail: state.reason };
  };
  const total = plan.action.steps.filter((s) => s.kind === 'click').length;
  try {
    if (plan.place.kind === 'native') {
      const app = plan.place.app;
      const state = await runConfirmedFlow(plan.action, (o) => d.runNative({ ...plan.action, appTarget: app }, o));
      return finish(state, total);
    }
    const place = plan.place;
    return await withChromeTab(async () => {
      const page = d.page();
      let work: { ref: ChromeTabRef; windowId: number } | null = null;
      try {
        let pid: number;
        let windowId: number;
        let urlNow: () => Promise<string | null>;
        if (place.kind === 'tab') {
          const tabs = await d.where.apple.listTabs(place.pid).catch(() => []);
          const still = tabs.find((t) => t.windowId === place.windowId && t.tabId === place.tabId);
          if (!still) return { ok: false, spoken: 'That Chrome tab is gone, so nothing was done.', phase: 'FAILED', commitsLanded: 0, detail: 'tab gone' };
          const focused = await d.where.apple.focusTab(place.pid, place.windowId, place.tabId);
          if (!focused) return { ok: false, spoken: 'That Chrome tab is gone, so nothing was done.', phase: 'FAILED', commitsLanded: 0, detail: 'tab gone' };
          let title = focused.title;
          if (plan.sameDocUrl && focused.url !== plan.sameDocUrl) {
            if (!sameDocumentChange(focused.url, plan.sameDocUrl)) return { ok: false, spoken: 'Your tab now shows a different page, so I left it alone. Nothing was done.', phase: 'FAILED', commitsLanded: 0, detail: 'not same document' };
            const info = await d.chrome.apple.navigate({ pid: place.pid, windowId: place.windowId, tabId: place.tabId }, plan.sameDocUrl, 8000);
            title = info?.title ?? title;
            if (d.settleMs > 0) await d.chrome.sleep(Math.min(d.settleMs, 2500));
          }
          pid = place.pid;
          windowId = await pinTab(page, pid, title);
          const ref = { pid, windowId: place.windowId, tabId: place.tabId };
          urlNow = async () => (await d.chrome.apple.tabInfo(ref).catch(() => null))?.url ?? null;
        } else {
          const pids = await d.chrome.apple.visibleChromePids().catch(() => [] as number[]);
          if (pids.length !== 1) return { ok: false, spoken: 'Google Chrome is not open (or there are two), so nothing was done.', phase: 'FAILED', commitsLanded: 0, detail: 'chrome' };
          pid = pids[0]!;
          work = await openWorkTab(d, page, pid, place.url);
          await sameDocumentHop(d, work.ref, plan.sameDocUrl ?? null);
          windowId = work.windowId;
          const ref = work.ref;
          urlNow = async () => (await d.chrome.apple.tabInfo(ref).catch(() => null))?.url ?? null;
        }
        const state = await runConfirmedFlow(plan.action, (o) => runChromePageAction(plan.action, { pid, windowId, url: urlNow, page, ...o }));
        return finish(state, total);
      } finally {
        if (work) await d.chrome.apple.closeTab(work.ref).catch(() => false);
        await page.close().catch(() => undefined);
      }
    });
  } catch (error) {
    return { ok: false, spoken: `That didn't go through: ${cleanReason(error instanceof Error ? error.message : String(error))} Nothing more was pressed.`, phase: 'FAILED', commitsLanded: 0, detail: String(error) };
  }
}

function cleanReason(reason: string): string {
  return String(reason ?? '').replace(/^(?:Commit did not land|Actuator error):\s*/i, '').replace(/^PROHIBITED_CONTROL_LABEL:\s*/i, '').trim().slice(0, 220);
}

/** Pure detection (no I/O): are these words this lane's? */
export function isGhostHandsIntent(text: string): boolean { return parseGhostHandsIntent(text) !== null; }

/** The services the lane knows (for the CLI / MCP listing). */
export function ghostHandsServices(): Array<{ id: string; name: string; hosts: readonly string[] }> {
  return webServices().map((s) => ({ id: s.id, name: s.name, hosts: s.hosts }));
}
