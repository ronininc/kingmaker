// Files into Google Drive by voice — what to say next: a question, a read-back, or why nothing can happen.
//
// The order is fixed: the FILES (which ones; none → said so; several → named and asked), then WHERE THEY CAN GO (no way
// to reach Drive from here → exactly what is missing; several Google accounts → which one; a named account that is not
// reachable → said so), then the FOLDER (none named → "Which folder in your Drive, or should I make a new one — and
// what should I call it?"; named and missing → "There's no folder called X in that Drive. Should I create it?"; named
// and there → used), and only then the read-back: files with sizes, account, folder (new or existing) and route.
import { formatBytes, listWords } from '../files/plan.js';
import type { CleanupRoots } from '../files/safety.js';
import type { DriveRequest, DriveSlot } from './request.js';
import { nameTokens } from './request.js';
import { findSources, PLACE_LABEL, type SourceFile } from './sources.js';
import { VIA_LABEL, type DriveDiscovery, type DriveMissing, type DriveRoute, type DriveVia } from './routes.js';

export type FolderDecision = { kind: 'root' } | { kind: 'existing'; id: string; name: string } | { kind: 'create'; name: string };

export type DrivePlanOutcome =
  | { type: 'question'; slot: DriveSlot; line: string; candidates?: string[] }
  | { type: 'not_found' | 'unavailable' | 'refused'; line: string }
  | { type: 'propose'; items: SourceFile[]; via: DriveVia; account: string; folder: FolderDecision; summary: string; bytes: number };

export const MAX_FILES = 20;
export const FOLDER_QUESTION = 'Which folder in your Drive, or should I make a new one — and what should I call it?';
export const FOLDER_NAME_QUESTION = 'What should I call the new folder?';
export const createQuestion = (name: string) => `There's no folder called ${name} in that Drive. Should I create it?`;

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const quoted = (req: DriveRequest) => `"${req.subjectDisplay || req.subject.join(' ')}"`;

function whereLabel(req: DriveRequest, searched: string[]): string {
  if (req.location) return PLACE_LABEL[req.location];
  return searched.length ? listWords(searched).replace(/ and /, ' or ') : 'your Desktop, Downloads or Documents';
}

/** "Solomon's Google Drive connector isn't signed in" — what is missing, in plain words. */
export function missingPhrase(m: DriveMissing, account: string | null): string {
  if (m.via === 'desktop') return 'Google Drive for desktop isn\'t installed on this Mac';
  const to = account ? ` to ${account}` : '';
  switch (m.reason) {
    case 'not_signed_in': return `Solomon's Google Drive connector isn't signed in${to}`;
    case 'read_only': return `Solomon's Google Drive connector${m.account ? ` (${m.account})` : ''} only has read access, so it can't upload`;
    case 'offline': return 'internet access is switched off in Solomon';
    case 'no_account': return "Solomon's Google Drive connector didn't say which account it is signed in to";
    case 'unreachable': return "I couldn't reach Google to check Solomon's Google Drive connector";
  }
}

function joinMissing(parts: string[]): string {
  const xs = [...new Set(parts)];
  return xs.length <= 1 ? (xs[0] ?? 'there is no way to reach Google Drive from here') : `${xs.slice(0, -1).join(', ')}, and ${xs[xs.length - 1]}`;
}

/** Does this account match what the owner said (an email, or a hint like "ronininc2026")? */
export function accountMatches(account: string, said: string): boolean {
  const a = account.toLowerCase();
  const s = said.toLowerCase();
  if (s.includes('@')) return a === s;
  const [local, domain = ''] = a.split('@');
  return local === s || local!.startsWith(s) || domain.split('.')[0] === s;
}

function pickFiles(req: DriveRequest, matches: SourceFile[]): SourceFile[] {
  const p = req.pick;
  if (!p) return matches;
  if (p.kind === 'all') return matches;
  if (p.kind === 'ordinal') return matches[p.index] ? [matches[p.index]!] : [];
  return matches.filter((m) => { const toks = nameTokens(m.name); return p.words.every((w) => toks.some((t) => t.startsWith(w) || (w.length >= 4 && t.includes(w)))); });
}

export function summaryFor(input: { items: SourceFile[]; account: string; via: DriveVia; folder: FolderDecision; saidMove: boolean }): string {
  const { items } = input;
  const bytes = items.reduce((n, f) => n + f.size, 0);
  const wheres = [...new Set(items.map((f) => f.where))];
  const from = wheres.length === 1 ? wheres[0]! : 'this Mac';
  const what = items.length === 1
    ? `${clip(items[0]!.name, 90)} (${formatBytes(items[0]!.size)})`
    : `${items.length} files (${listWords(items.map((f) => clip(f.name, 40)), 3)}; ${formatBytes(bytes)} in all)`;
  const folder = input.folder.kind === 'root' ? 'at the top of My Drive'
    : input.folder.kind === 'existing' ? `into your existing ${clip(input.folder.name, 60)} folder`
      : `into a new folder called ${clip(input.folder.name, 60)}`;
  const how = input.via === 'connector' ? `through ${VIA_LABEL.connector}` : 'by copying into Google Drive for desktop on this Mac, which syncs it';
  const stays = input.saidMove ? ` The original${items.length === 1 ? '' : 's'} stay${items.length === 1 ? 's' : ''} on ${from === 'this Mac' ? 'this Mac' : from}.` : '';
  return `Upload ${what} from ${from} to the Google Drive of ${input.account}, ${folder}, ${how}?${stays}`;
}

export interface PlanDeps { roots: CleanupRoots; discover: () => Promise<DriveDiscovery> }

/** Plan one request against this Mac and the owner's Drive. Reads only. */
export async function planDriveRequest(req: DriveRequest, deps: PlanDeps): Promise<DrivePlanOutcome> {
  // 1. the files
  if (!req.subject.length) {
    return {
      type: 'question', slot: 'files',
      line: req.location
        ? `Which files on ${PLACE_LABEL[req.location]} should I put in your Drive? Tell me what they're called.`
        : "Which files should I put in your Drive? Tell me what they're called and where they are, like: the backup zip on my Desktop.",
    };
  }
  const found = await findSources(req, deps.roots);
  const where = whereLabel(req, found.searched);
  if (!found.matches.length) {
    if (found.secrets.length) return { type: 'refused', line: `The only match on ${where} is ${listWords(found.secrets.map((s) => clip(s)), 2)}, which looks like a key or credentials file, so I won't upload it.` };
    if (found.folders.length) return { type: 'refused', line: `${listWords(found.folders.map((s) => clip(s)), 2)} on ${where} ${found.folders.length === 1 ? 'is a folder' : 'are folders'}, and I only upload files. Zip it first and ask me again.` };
    return { type: 'not_found', line: `I don't see any files with ${quoted(req)} in the name on ${where}, so nothing was uploaded.` };
  }
  if (found.matches.length > 8 && !req.pick) {
    return { type: 'question', slot: 'files', line: `${quoted(req)} matches ${found.matches.length} files on ${where}. Say more of the name.` };
  }
  const items = pickFiles(req, found.matches);
  const held = found.secrets.length ? ` I left out ${listWords(found.secrets.map((s) => clip(s)), 2)}: ${found.secrets.length === 1 ? 'it looks' : 'they look'} like a key or credentials file.` : '';
  if (found.matches.length > 1 && (!req.pick || items.length === 0)) {
    const shown = found.matches.map((f) => `${clip(f.name)} (${formatBytes(f.size)})`);
    return {
      type: 'question', slot: 'pick', candidates: found.matches.map((f) => f.name),
      line: `I found ${found.matches.length} files on ${where} with ${quoted(req)} in the name: ${listWords(shown, 6)}. Which one, or all of them?${held}`,
    };
  }
  if (items.length > MAX_FILES) return { type: 'refused', line: `That's ${items.length} files; I put at most ${MAX_FILES} in Drive at a time. Name fewer.` };

  // 2. where they can go
  const discovery = await deps.discover();
  const said = req.account;
  if (!discovery.routes.length) {
    const fix = discovery.missing.some((m) => m.via === 'connector' && (m.reason === 'not_signed_in' || m.reason === 'read_only'))
      ? ` To fix it, connect Google Drive in Solomon's connectors with upload access${said ? ` as ${said}` : ''}, or install Google Drive for desktop.`
      : '';
    return { type: 'unavailable', line: `I can't put files in your Google Drive from here: ${joinMissing(discovery.missing.map((m) => missingPhrase(m, said)))}. Nothing was uploaded.${fix}` };
  }
  let routes: DriveRoute[] = discovery.routes;
  if (said) {
    routes = routes.filter((r) => accountMatches(r.account, said));
    if (!routes.length) {
      const parts: string[] = [];
      const connector = discovery.routes.find((r) => r.via === 'connector');
      if (connector) parts.push(`Solomon's Google Drive connector is signed in to ${connector.account}, not ${said}`);
      else { const m = discovery.missing.find((x) => x.via === 'connector'); if (m) parts.push(missingPhrase(m, said)); }
      const desk = discovery.routes.filter((r) => r.via === 'desktop').map((r) => r.account);
      if (desk.length) parts.push(`Google Drive for desktop on this Mac is signed in to ${listWords(desk, 3)}, not ${said}`);
      else if (discovery.missing.some((x) => x.via === 'desktop')) parts.push(missingPhrase({ via: 'desktop', reason: 'not_installed' }, said));
      return { type: 'unavailable', line: `I can't reach ${said}'s Google Drive from here: ${joinMissing(parts)}. Nothing was uploaded.` };
    }
  }
  const accounts = [...new Set(routes.map((r) => r.account))];
  if (accounts.length > 1) {
    return { type: 'question', slot: 'account', candidates: accounts, line: `Which Google account should they go to: ${listWords(accounts, 4).replace(/ and ([^,]+)$/, ' or $1')}?` };
  }
  const route = routes[0]!; // discovery lists the connector first: the best route for this account

  // 3. the folder
  const f = req.folder;
  if (!f) return { type: 'question', slot: 'folder', line: FOLDER_QUESTION };
  let folder: FolderDecision;
  if (f.mode === 'root') folder = { kind: 'root' };
  else if (f.mode === 'new' && !f.name) return { type: 'question', slot: 'folder_name', line: FOLDER_NAME_QUESTION };
  else {
    const name = f.name!;
    let existing;
    try { existing = await route.findFolders(name); } catch (error) {
      return { type: 'unavailable', line: `I couldn't look up the folders in ${route.account}'s Drive: ${clip(error instanceof Error ? error.message : String(error), 160)}. Nothing was uploaded.` };
    }
    if (existing.length > 1) return { type: 'question', slot: 'folder', line: `There are ${existing.length} folders called ${name} in that Drive, so I can't tell which one you mean. Which folder, or should I make a new one with another name?` };
    if (existing.length === 1) folder = { kind: 'existing', id: existing[0]!.id, name: existing[0]!.name };
    else if (f.mode === 'new' || req.createConfirmed) folder = { kind: 'create', name };
    else return { type: 'question', slot: 'create', line: createQuestion(name) };
  }

  // 4. the read-back
  const bytes = items.reduce((n, x) => n + x.size, 0);
  return { type: 'propose', items, via: route.via, account: route.account, folder, bytes, summary: summaryFor({ items, account: route.account, via: route.via, folder, saidMove: req.saidMove }) };
}
