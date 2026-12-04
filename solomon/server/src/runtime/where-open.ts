// WHERE IT'S OPEN — Sol Ghost finds a named app or web service wherever the operator has it open, and acts there
// (operator 2026-10-08: "if i say 'hey ghost mute my groupchat on discord' that it finds where its open and does so,
// this counts as a chrome manipulation and not a discord one; that behavior should be consistent philosophy at every
// level"). Ghost never uses a service maker's API or connector to act: it drives the app wherever it is open.
//
// Resolution order, one answer:
//   1. a running NATIVE app of that service (Discord.app, Slack.app …) → act there through the hands (mac_app);
//   2. a TAB in his visible Google Chrome (any normal window; incognito windows are never read) whose URL host is the
//      service's (a small host table), else whose title/host contains the spoken name → act on that PAGE;
//   3. not open → its web app opens through the screened opener (a NEW window, Apple events; his tabs untouched).
// Reading his tab list, bringing one tab forward (set its window's active tab and window index) and opening a NEW
// window are BENIGN: none of them closes or changes any other tab. Everything that changes a page is a governed
// commit decided elsewhere (ghost-hands-lane.ts, chrome-page-hands.ts).
import { runJxa } from './chrome-by-hands.js';
import { homeCrm } from './home-crm.js';

/** One web service Ghost knows by name. `hosts` match the tab's hostname exactly or as a parent domain. */
export interface WebService {
  id: string;
  /** How people name it ("Discord", "my CRM"). */
  name: string;
  spoken: readonly string[];
  hosts: readonly string[];
  /** A path the tab must be under to count (the CRM is /admin on ronininc.org). */
  pathPrefix?: string;
  /** Where its web app opens when it is not open anywhere. */
  webUrl: string;
  /** Native Mac apps of the same service, by process name. */
  nativeApps: readonly string[];
}

export const WEB_SERVICES: readonly WebService[] = Object.freeze([
  { id: 'discord', name: 'Discord', spoken: ['discord'], hosts: ['discord.com', 'discordapp.com'], webUrl: 'https://discord.com/channels/@me', nativeApps: ['Discord'] },
  { id: 'slack', name: 'Slack', spoken: ['slack'], hosts: ['app.slack.com', 'slack.com'], webUrl: 'https://app.slack.com/client', nativeApps: ['Slack'] },
  { id: 'gmail', name: 'Gmail', spoken: ['gmail', 'google mail', 'my email', 'my inbox', 'email', 'inbox'], hosts: ['mail.google.com'], webUrl: 'https://mail.google.com/mail/u/0/#inbox', nativeApps: [] },
  { id: 'whatsapp', name: 'WhatsApp', spoken: ['whatsapp', 'whats app', 'whatsapp web'], hosts: ['web.whatsapp.com'], webUrl: 'https://web.whatsapp.com/', nativeApps: ['WhatsApp'] },
  { id: 'ronin-crm', name: 'your CRM', spoken: ['crm', 'my crm', 'the crm', 'ronin crm', 'ronin', 'kingmaker', 'ronininc', 'ronin inc', 'admin', 'my admin'], hosts: ['www.ronininc.org', 'ronininc.org'], pathPrefix: '/admin', webUrl: 'https://www.ronininc.org/admin/', nativeApps: [] },
  { id: 'orosolu-crm', name: 'the Orosolu CRM', spoken: ['orosolu crm', 'orosolu'], hosts: ['crm.orosolu.org'], webUrl: 'https://crm.orosolu.org/', nativeApps: [] },
  { id: 'telegram', name: 'Telegram', spoken: ['telegram'], hosts: ['web.telegram.org'], webUrl: 'https://web.telegram.org/', nativeApps: ['Telegram'] },
  { id: 'messenger', name: 'Messenger', spoken: ['messenger', 'facebook messenger'], hosts: ['www.messenger.com', 'messenger.com'], webUrl: 'https://www.messenger.com/', nativeApps: ['Messenger'] },
  { id: 'instagram', name: 'Instagram', spoken: ['instagram', 'insta', 'ig'], hosts: ['www.instagram.com', 'instagram.com'], webUrl: 'https://www.instagram.com/direct/inbox/', nativeApps: [] },
  { id: 'x', name: 'X', spoken: ['twitter', 'x', 'x dot com'], hosts: ['x.com', 'twitter.com'], webUrl: 'https://x.com/home', nativeApps: [] },
  { id: 'linkedin', name: 'LinkedIn', spoken: ['linkedin', 'linked in'], hosts: ['www.linkedin.com', 'linkedin.com'], webUrl: 'https://www.linkedin.com/feed/', nativeApps: [] },
  { id: 'google-calendar', name: 'Google Calendar', spoken: ['google calendar', 'gcal'], hosts: ['calendar.google.com'], webUrl: 'https://calendar.google.com/', nativeApps: [] },
  { id: 'google-drive', name: 'Google Drive', spoken: ['google drive', 'drive', 'google docs', 'docs'], hosts: ['drive.google.com', 'docs.google.com'], webUrl: 'https://drive.google.com/', nativeApps: [] },
  { id: 'notion', name: 'Notion', spoken: ['notion'], hosts: ['www.notion.so', 'notion.so'], webUrl: 'https://www.notion.so/', nativeApps: ['Notion'] },
  { id: 'github', name: 'GitHub', spoken: ['github', 'git hub'], hosts: ['github.com'], webUrl: 'https://github.com/', nativeApps: [] },
  { id: 'youtube', name: 'YouTube', spoken: ['youtube', 'you tube'], hosts: ['www.youtube.com', 'youtube.com'], webUrl: 'https://www.youtube.com/', nativeApps: [] },
  { id: 'spotify', name: 'Spotify', spoken: ['spotify'], hosts: ['open.spotify.com'], webUrl: 'https://open.spotify.com/', nativeApps: ['Spotify'] },
  { id: 'cloudflare', name: 'Cloudflare', spoken: ['cloudflare'], hosts: ['dash.cloudflare.com'], webUrl: 'https://dash.cloudflare.com/', nativeApps: [] },
]);

const norm = (s: unknown): string => String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9.@ ]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The services as THIS device sees them: "my CRM" is the device's home CRM (SOLOMON_HOME_CRM_URL). When that is a
 * different CRM, the CRM entry points at its host and the Ronin-only names ("ronin", "kingmaker"…) are dropped.
 */
export function webServices(env: NodeJS.ProcessEnv = process.env): readonly WebService[] {
  const home = homeCrm(env);
  // No CRM on this device (SOLOMON_CRM_DEFAULT=none): "my CRM" names nothing; every other site is plain Chrome.
  if (home.none) return WEB_SERVICES.filter((s) => s.id !== 'ronin-crm');
  if (!home.configured || home.isRonin) return WEB_SERVICES;
  const bare = home.host.replace(/^www\./, '');
  const path = new URL(home.url).pathname.replace(/\/+$/, '');
  return WEB_SERVICES.map((s) => s.id !== 'ronin-crm' ? s : {
    ...s, spoken: ['crm', 'my crm', 'the crm', 'my accounts', 'admin', 'my admin', bare],
    hosts: bare === home.host ? [home.host] : [home.host, bare], pathPrefix: path || undefined, webUrl: home.url,
  });
}

/** The web service a spoken phrase names ("my Discord", "the CRM", "discord dot com"), or null. Pure. */
export function findWebService(spoken: string): WebService | null {
  const key = norm(spoken).replace(/\s+dot\s+(com|org|net|io)\b/g, '.$1').replace(/^(?:my|the|our|your)\s+/, '').replace(/\s+(?:app|application|web|website|site|tab|page)$/, '').trim();
  if (!key) return null;
  for (const s of webServices()) {
    if (s.spoken.some((w) => w === key || `my ${key}` === w)) return s;
    if (s.hosts.some((h) => h === key || h.replace(/^www\./, '') === key)) return s;
  }
  return null;
}

/** Does this URL belong to the service (host exact or parent domain, under its path prefix)? Pure. */
export function urlIsService(url: string, s: WebService): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.toLowerCase();
  const hostOk = s.hosts.some((h) => host === h || host.endsWith(`.${h}`));
  return hostOk && (!s.pathPrefix || u.pathname === s.pathPrefix || u.pathname.startsWith(`${s.pathPrefix}/`) || u.pathname.startsWith(s.pathPrefix));
}

// ── Apple events (his visible Chrome) and the running native apps ─────────────────────────────────────

export interface ChromeTabRow { windowId: string; windowIndex: number; tabId: string; tabIndex: number; active: boolean; url: string; title: string }

export interface WhereOpenApple {
  visibleChromePids(): Promise<number[]>;
  /** Every tab of every NORMAL window (incognito windows are skipped, never read). */
  listTabs(pid: number): Promise<ChromeTabRow[]>;
  /** Bring one tab forward: its window's active tab, then the window's index. Nothing closes or navigates. */
  focusTab(pid: number, windowId: string, tabId: string): Promise<{ url: string; title: string } | null>;
}

export interface WhereOpenDeps {
  apple: WhereOpenApple;
  /** Names of the regular (Dock) apps running now. Never launches anything. */
  runningApps(): Promise<string[]>;
}

const JXA_LIST_TABS = `function run(argv) {
  const chrome = Application(Number(argv[0]));
  const out = [];
  const ws = chrome.windows();
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    let mode = 'normal';
    try { mode = String(w.mode()); } catch (e) {}
    if (mode === 'incognito') continue;
    const active = w.activeTabIndex();
    const tabs = w.tabs();
    for (let t = 0; t < tabs.length; t++) {
      out.push({ windowId: String(w.id()), windowIndex: w.index(), tabId: String(tabs[t].id()), tabIndex: t + 1, active: active === t + 1, url: String(tabs[t].url()), title: String(tabs[t].title()) });
    }
  }
  return JSON.stringify(out);
}`;

const JXA_FOCUS_TAB = `function run(argv) {
  const chrome = Application(Number(argv[0]));
  const w = chrome.windows().find((x) => String(x.id()) === argv[1]);
  if (!w) return 'null';
  const tabs = w.tabs();
  let at = -1;
  for (let t = 0; t < tabs.length; t++) if (String(tabs[t].id()) === argv[2]) at = t + 1;
  if (at < 0) return 'null';
  if (w.activeTabIndex() !== at) w.activeTabIndex = at;
  if (w.index() !== 1) w.index = 1;
  const tab = tabs[at - 1];
  return JSON.stringify({ url: String(tab.url()), title: String(tab.title()) });
}`;

const JXA_RUNNING_APPS = `ObjC.import('AppKit');
function run() {
  const apps = $.NSWorkspace.sharedWorkspace.runningApplications;
  const names = [];
  for (let i = 0; i < apps.count; i++) {
    const a = apps.objectAtIndex(i);
    if (Number(a.activationPolicy) === 0 && !a.terminated) names.push(String(ObjC.unwrap(a.localizedName) || ''));
  }
  return JSON.stringify(names);
}`;

const parse = <T>(raw: string, fallback: T): T => { try { return JSON.parse(raw) as T; } catch { return fallback; } };

export const defaultWhereOpenApple: WhereOpenApple = {
  async visibleChromePids() {
    const { defaultChromeAppleEvents } = await import('./chrome-by-hands.js');
    return defaultChromeAppleEvents.visibleChromePids();
  },
  async listTabs(pid) { return parse<ChromeTabRow[]>(await runJxa(JXA_LIST_TABS, [String(pid)], { timeoutMs: 10_000 }), []); },
  async focusTab(pid, windowId, tabId) { return parse<{ url: string; title: string } | null>(await runJxa(JXA_FOCUS_TAB, [String(pid), windowId, tabId], { timeoutMs: 8000 }), null); },
};

export const defaultWhereOpenDeps: WhereOpenDeps = {
  apple: defaultWhereOpenApple,
  async runningApps() { return parse<string[]>(await runJxa(JXA_RUNNING_APPS, [], { timeoutMs: 8000 }), []); },
};

let depsOverride: Partial<WhereOpenDeps> | null = null;
export function whereOpenDeps(): WhereOpenDeps { return { ...defaultWhereOpenDeps, ...(depsOverride ?? {}) }; }
/** Test seam: fake Apple events / running apps. Null restores the real ones. */
export function __setWhereOpenForTests(deps: Partial<WhereOpenDeps> | null): void { depsOverride = deps; }

// ── Resolution ───────────────────────────────────────────────────────────────────────────────────────

export type WhereOpen =
  | { kind: 'native'; service: WebService | null; app: string }
  | { kind: 'tab'; service: WebService | null; pid: number; tab: ChromeTabRow; matchedBy: 'host' | 'name' }
  | { kind: 'not-open'; service: WebService | null; pid: number; openUrl: string | null; reason: string }
  | { kind: 'no-chrome'; service: WebService | null; reason: string };

export interface WhereOpenOptions {
  /** Prefer a tab whose path is already here (the section a recipe acts in). */
  preferPath?: RegExp;
  /** Never resolve to a native app (the CRM, a web-only recipe). */
  webOnly?: boolean;
}

const sameName = (a: string, b: string): boolean => norm(a).replace(/\.app$/, '') === norm(b).replace(/\.app$/, '');

/** Rank tabs of one service: already in the wanted section, then the active tab of a window, then window order. */
function rankTabs(tabs: ChromeTabRow[], preferPath?: RegExp): ChromeTabRow[] {
  const inSection = (t: ChromeTabRow) => { if (!preferPath) return false; try { return preferPath.test(new URL(t.url).pathname); } catch { return false; } };
  return [...tabs].sort((a, b) => (Number(inSection(b)) - Number(inSection(a))) || (Number(b.active) - Number(a.active)) || (a.windowIndex - b.windowIndex) || (a.tabIndex - b.tabIndex));
}

/**
 * Where is `spoken` open? A known service resolves by its host table; an unknown name only by a tab whose title or
 * host contains it (or a running app of exactly that name). Never throws; never opens or changes anything.
 */
export async function resolveWhereOpen(spoken: string, opts: WhereOpenOptions = {}, deps: WhereOpenDeps = whereOpenDeps()): Promise<WhereOpen> {
  const service = findWebService(spoken);
  const name = norm(spoken).replace(/^(?:my|the|our|your)\s+/, '');
  if (!opts.webOnly) {
    const wanted = service ? service.nativeApps : name ? [name] : [];
    if (wanted.length) {
      const running = await deps.runningApps().catch(() => [] as string[]);
      const hit = running.find((r) => wanted.some((w) => sameName(r, w)));
      if (hit) return { kind: 'native', service, app: hit };
    }
  }
  const pids = await deps.apple.visibleChromePids().catch(() => [] as number[]);
  if (pids.length !== 1) {
    // His Chrome is never cold-launched (LaunchServices can route to a headless Chrome of the same bundle).
    return { kind: 'no-chrome', service, reason: pids.length === 0 ? 'Google Chrome is not open on this Mac. Open Chrome and ask again.' : 'More than one Google Chrome is running, so I could not tell which one is yours.' };
  }
  const pid = pids[0]!;
  const tabs = (await deps.apple.listTabs(pid).catch(() => [] as ChromeTabRow[])).filter((t) => /^https?:/i.test(t.url));
  if (service) {
    const byHost = tabs.filter((t) => urlIsService(t.url, service));
    if (byHost.length) return { kind: 'tab', service, pid, tab: rankTabs(byHost, opts.preferPath)[0]!, matchedBy: 'host' };
  }
  const needle = service ? norm(service.name) : name;
  if (needle && needle.length >= 3) {
    const byName = tabs.filter((t) => {
      let host = '';
      try { host = new URL(t.url).hostname.toLowerCase(); } catch { /* skip */ }
      return host.includes(needle.replace(/\s+/g, '')) || norm(t.title).split(/[|•·—-]/).some((part) => norm(part) === needle || norm(part).startsWith(`${needle} `));
    });
    if (byName.length) return { kind: 'tab', service, pid, tab: rankTabs(byName, opts.preferPath)[0]!, matchedBy: 'name' };
  }
  return { kind: 'not-open', service, pid, openUrl: service?.webUrl ?? null, reason: `${service?.name ?? spoken} is not open in your Chrome.` };
}

/** How the place is said ("your Discord tab in Chrome", "the Discord app"). */
export function spokenPlace(w: WhereOpen): string {
  const n = w.service?.name ?? 'that';
  if (w.kind === 'native') return `the ${w.app} app`;
  if (w.kind === 'tab') return `your ${n === 'your CRM' ? 'CRM' : n} tab in Chrome`;
  return `${n} in a new Chrome window`;
}
