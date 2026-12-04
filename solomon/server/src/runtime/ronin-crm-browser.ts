// RONIN CRM THROUGH HIS SIGNED-IN CHROME — when no Solomon CRM token is in the vault, the operator's CRM READS
// ("give me my CRM situation report", "who are my latest leads", "how's the pipeline") are answered from his own
// logged-in ronininc.org admin pages, read in his Chrome through the browser web-read lane (in Sol Ghost: Hands of
// Horus, chrome-by-hands.ts; else the Chrome connector when it is live). Operator 2026-10-07: "it's not linked but my
// chrome is saved as logged in so it shouldn't be an issue".
//
// READ ONLY. Pages are opened in a new background tab and closed; nothing on them is clicked. Every CRM WRITE stays
// on the governed token path (ronin-crm-mcp.ts) and, without a token, says how to add one. The admin console routes
// its tabs by URL hash (public/admin/admin.js: location.hash → tab), so each read is one URL.
import { browserWebStatus, readInBrowser, type BrowserWebPage, type BrowserWebStatus } from './browser-web-bridge.js';
import { homeCrm, NO_CRM_OFFER } from './home-crm.js';
import { RONIN_CRM_CONNECT_HINT, RONIN_CRM_DEFAULT_SERVER_URL } from './ronin-crm-mcp.js';
import { headlessRuntime } from './headless-owner-console.js';

/** The admin console's tabs Solomon reads (data-tab ids of public/admin/index.html). */
export const RONIN_CRM_PAGES = {
  brief: { hash: 'brief', name: 'Daily Brief' },
  overview: { hash: 'overview', name: 'Overview' },
  pipeline: { hash: 'pipeline', name: 'Pipeline' },
  leads: { hash: 'leads', name: 'Leads' },
  contacts: { hash: 'contacts', name: 'Contacts' },
  reports: { hash: 'reports', name: 'Reports' },
} as const;
export type RoninCrmPage = keyof typeof RONIN_CRM_PAGES;

/** The CRM's origin: the configured MCP endpoint's origin (RONIN_CRM_MCP_URL), else www.ronininc.org. */
export function roninCrmOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const home = homeCrm(env);
  if (home.none) return '';
  if (home.configured) return home.origin;
  for (const raw of [env.RONIN_CRM_MCP_URL, RONIN_CRM_DEFAULT_SERVER_URL]) {
    try { const u = new URL(String(raw ?? '')); if (u.protocol === 'https:') return u.origin; } catch { /* next */ }
  }
  return 'https://www.ronininc.org';
}

export function roninCrmPageUrl(page: RoninCrmPage, env: NodeJS.ProcessEnv = process.env): string {
  return `${roninCrmOrigin(env)}/admin/#${RONIN_CRM_PAGES[page].hash}`;
}

/** How the operator adds the token: the Sol Ghost console's `:key ronin-crm` headless, the window's flow otherwise. */
export function roninCrmConnectHint(env: NodeJS.ProcessEnv = process.env): string {
  if (homeCrm(env).none) return NO_CRM_OFFER;
  if (!headlessRuntime(env)) return RONIN_CRM_CONNECT_HINT;
  return 'Type :key ronin-crm at the Kingmaker console and paste the Solomon token from your CRM admin (Connections, Issue Solomon token).';
}

export type RoninCrmBrowserRead =
  | { ok: true; page: RoninCrmPage; url: string; lines: string[]; receiptId: string | null; via: string }
  | { ok: false; state: 'NOT_AVAILABLE' | 'SIGN_IN_REQUIRED' | 'BLOCKED'; reason: string };

export interface RoninCrmBrowserDeps {
  status?: (tenantId: string) => BrowserWebStatus;
  read?: (tenantId: string, url: string) => Promise<BrowserWebPage>;
  env?: NodeJS.ProcessEnv;
}

/** Is a CRM read through his Chrome possible right now (the browser web-read lane is live)? */
export function roninCrmBrowserAvailable(tenantId: string, deps: RoninCrmBrowserDeps = {}): boolean {
  // The admin pages read here are the Ronin admin's: never on a device with no CRM or another CRM.
  if (!homeCrm(deps.env ?? process.env).isRonin) return false;
  return (deps.status ?? browserWebStatus)(tenantId).state === 'LIVE';
}

/** Read one CRM admin page in his Chrome. Never throws. */
export async function readRoninCrmPage(tenantId: string, page: RoninCrmPage, deps: RoninCrmBrowserDeps = {}): Promise<RoninCrmBrowserRead> {
  const status = (deps.status ?? browserWebStatus)(tenantId);
  if (status.state !== 'LIVE') return { ok: false, state: 'NOT_AVAILABLE', reason: status.detail };
  const url = roninCrmPageUrl(page, deps.env);
  const read = deps.read ?? ((t: string, u: string) => readInBrowser(t, u, { purpose: 'platform', deadlineMs: 30_000 }));
  let result: BrowserWebPage;
  try { result = await read(tenantId, url); } catch (error) { return { ok: false, state: 'BLOCKED', reason: error instanceof Error ? error.message : String(error) }; }
  if (result.state === 'SIGN_IN_REQUIRED') return { ok: false, state: 'SIGN_IN_REQUIRED', reason: result.reason ?? 'The CRM asks you to sign in.' };
  if (result.state !== 'READ') return { ok: false, state: 'BLOCKED', reason: result.reason ?? 'Chrome could not read the CRM page.' };
  // A redirect off the CRM's own host (to a login provider, say) is not the CRM.
  try { if (new URL(result.url).host !== new URL(url).host) return { ok: false, state: 'SIGN_IN_REQUIRED', reason: `Chrome ended on ${new URL(result.url).host}, not your CRM: it looks like you need to sign in.` }; } catch { /* normalize kept only https */ }
  const lines = result.text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 1);
  if (lines.length === 0) return { ok: false, state: 'BLOCKED', reason: `The ${RONIN_CRM_PAGES[page].name} page opened in Chrome but showed no readable text.` };
  return { ok: true, page, url: result.url, lines, receiptId: result.receiptId, via: status.label ?? 'your Chrome' };
}

const MAX_LINES = 14;
const MAX_CHARS = 900;

/** The spoken answer from a CRM page read: what the page says, verbatim lines, capped — never a model's guess. */
export function roninCrmPageAnswer(read: Extract<RoninCrmBrowserRead, { ok: true }>, focus?: string | null): string {
  const page = RONIN_CRM_PAGES[read.page].name;
  let lines = read.lines;
  if (focus) {
    const want = focus.toLowerCase();
    const hit = lines.findIndex((l) => l.toLowerCase().includes(want));
    if (hit < 0) return `${focus} isn't on the first screen of your CRM's ${page} page (read in ${read.via}). Add the CRM token and I can look them up directly.`;
    lines = lines.slice(hit, hit + 6);
  }
  const picked: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (picked.length >= MAX_LINES || size + line.length > MAX_CHARS) break;
    picked.push(line);
    size += line.length + 2;
  }
  return `From your CRM's ${page} page, read in ${read.via}: ${picked.join('; ')}.`;
}

/** The answer when the Chrome read did not work, with how to fix it. */
export function roninCrmBrowserProblem(read: Extract<RoninCrmBrowserRead, { ok: false }>, env: NodeJS.ProcessEnv = process.env): string {
  if (read.state === 'SIGN_IN_REQUIRED') return `Your CRM asks you to sign in. Sign in to ronininc.org in Chrome (I never type passwords), then ask again. ${roninCrmConnectHint(env)}`;
  return `I couldn't read your CRM in Chrome: ${read.reason} ${roninCrmConnectHint(env)}`;
}
