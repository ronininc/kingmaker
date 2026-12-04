// Files into Google Drive by voice — the ways a file can reach the owner's Drive from this Mac, best first.
//
//   1. 'connector': Solomon's own Google Drive connector (the Google Workspace OAuth vault, or GOOGLE_CLIENT_ID /
//      GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN in the environment). An upload goes through Google's Drive API
//      (resumable upload, streamed from disk). It needs a write scope (drive or drive.file); the bound account is read
//      from Drive itself (about.user.emailAddress).
//   2. 'desktop': Google Drive for desktop's synced folder, ~/Library/CloudStorage/GoogleDrive-<account>/My Drive. A
//      local copy into that folder; the Drive app syncs it. One route per signed-in account.
//
// Nothing here decides what may be uploaded or runs without the owner's yes: discovery and folder lookups are READS
// (the planning tool), createFolder/upload run only behind the ToolGate after the read-back was confirmed. The browser
// and its native file picker are never driven. What is missing is reported in plain words, never worked around.
//
// This is a deliberate, narrow exception to "the Drive write lane uploads only what Solomon generated"
// (google-drive-write.ts): the owner names his own files, hears them read back with sizes, account and folder, and
// says yes. Secrets are never selectable (sources.ts).
import { constants as fsConstants, createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { Readable } from 'node:stream';
import { assertInternetAllowed } from '../../../internet-governance.js';
import { assertNoBiometricEgress } from '../../../egress-firewall.js';
import { getGoogleWorkspaceVaultStatus, readGoogleWorkspaceAccessToken } from '../../../google-workspace-readonly-auth.js';
import { readEnvFile } from '../../../../providers/config-store.js';
import { mimeTypeFor } from '../../../google-drive-write.js';

export type DriveVia = 'connector' | 'desktop';

export interface DriveFolderRef { id: string; name: string; link?: string | null }
export interface DriveUploadResult { id: string; name: string; bytes: number; link: string | null; verified: boolean }

export interface DriveRoute {
  via: DriveVia;
  /** The Google account (email, lowercase). */
  account: string;
  /** Folders with exactly this name (case-insensitive) that are not in the trash. */
  findFolders(name: string): Promise<DriveFolderRef[]>;
  /** A new folder at the top of My Drive. */
  createFolder(name: string): Promise<DriveFolderRef>;
  /** Upload (or copy) one file into the folder; null = the top of My Drive. Never overwrites. */
  upload(src: { path: string; name: string; size: number }, parent: DriveFolderRef | null, signal?: AbortSignal): Promise<DriveUploadResult>;
}

export type DriveMissing =
  | { via: 'connector'; reason: 'not_signed_in' | 'read_only' | 'unreachable' | 'offline' | 'no_account'; account?: string | null; detail?: string }
  | { via: 'desktop'; reason: 'not_installed' };

export interface DriveDiscovery { routes: DriveRoute[]; missing: DriveMissing[] }
export type DriveDiscover = (input: { tenantId: string }) => Promise<DriveDiscovery>;

export const VIA_LABEL: Record<DriveVia, string> = { connector: "Solomon's Google Drive connector", desktop: 'Google Drive for desktop on this Mac' };

// ── the connector (Google Drive API) ────────────────────────────────────────────────────────────────────
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const WRITE_SCOPES = ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/drive.file'];
const REQUEST_TIMEOUT_MS = 20_000;

export type FetchLike = (url: string, init?: RequestInit & { duplex?: 'half' }) => Promise<Response>;

function envValue(env: Record<string, string | undefined>, keys: string[]): string {
  for (const k of keys) { const v = String(env[k] ?? '').trim(); if (v) return v; }
  return '';
}

function mergedEnv(): Record<string, string | undefined> {
  let file: Record<string, string> = {};
  try { file = readEnvFile() as Record<string, string>; } catch { file = {}; }
  return { ...file, ...process.env };
}

interface ConnectorToken { token: string; scopes: string[] | null }

/** The connector's access token, or why there is none. Never logged, never returned to a caller of this module. */
async function connectorToken(tenantId: string, fetchImpl: FetchLike): Promise<ConnectorToken | DriveMissing> {
  const env = mergedEnv();
  const clientId = envValue(env, ['GOOGLE_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_ID']);
  const clientSecret = envValue(env, ['GOOGLE_CLIENT_SECRET', 'GOOGLE_OAUTH_CLIENT_SECRET']);
  const refresh = envValue(env, ['GOOGLE_REFRESH_TOKEN', 'GOOGLE_OAUTH_REFRESH_TOKEN']);
  if (clientId && clientSecret && refresh) {
    try { assertInternetAllowed('https://oauth2.googleapis.com/token', 'google drive upload: token refresh'); } catch { return { via: 'connector', reason: 'offline' }; }
    try {
      const r = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refresh, grant_type: 'refresh_token' }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const body = await r.json().catch(() => ({})) as { access_token?: string; scope?: string };
      if (!r.ok || !body.access_token) return { via: 'connector', reason: 'not_signed_in', detail: `token refresh HTTP ${r.status}` };
      return { token: body.access_token, scopes: body.scope ? body.scope.split(/\s+/) : null };
    } catch (error) {
      return { via: 'connector', reason: 'unreachable', detail: error instanceof Error ? error.message : String(error) };
    }
  }
  const status = getGoogleWorkspaceVaultStatus(tenantId, ['https://www.googleapis.com/auth/drive.readonly']);
  if (!status.accessTokenStored || !status.tokenEndpointValidated) return { via: 'connector', reason: 'not_signed_in' };
  if (!status.grantedScopes.some((s) => WRITE_SCOPES.includes(s))) return { via: 'connector', reason: 'read_only' };
  try {
    const token = await readGoogleWorkspaceAccessToken({ tenantId, serviceId: 'google_drive', actorId: `drive-upload:${tenantId}` });
    return { token, scopes: status.grantedScopes };
  } catch (error) {
    return { via: 'connector', reason: 'not_signed_in', detail: error instanceof Error ? error.message : String(error) };
  }
}

function escapeQueryValue(v: string): string { return v.replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

export function googleConnectorRoute(input: { token: string; account: string; fetchImpl?: FetchLike }): DriveRoute {
  const fetchImpl: FetchLike = input.fetchImpl ?? ((url, init) => fetch(url, init as RequestInit));
  const auth = { authorization: `Bearer ${input.token}` };
  const guard = (url: string, why: string) => assertInternetAllowed(url, `google drive upload: ${why}`);
  const json = async (r: Response): Promise<Record<string, unknown>> => (await r.json().catch(() => ({}))) as Record<string, unknown>;
  const fail = async (r: Response, what: string): Promise<never> => {
    const body = await json(r);
    const msg = String((body.error as { message?: string } | undefined)?.message ?? `HTTP ${r.status}`).slice(0, 200);
    throw new Error(r.status === 401 || r.status === 403 ? `Google refused ${what} (${msg})` : `Google rejected ${what}: ${msg}`);
  };
  return {
    via: 'connector',
    account: input.account,
    async findFolders(name) {
      const q = `mimeType='${FOLDER_MIME}' and name='${escapeQueryValue(name)}' and trashed=false`;
      const url = `${DRIVE_API}/files?${new URLSearchParams({ q, fields: 'files(id,name,webViewLink)', pageSize: '10', spaces: 'drive' })}`;
      guard(url, 'find folder');
      const r = await fetchImpl(url, { headers: { ...auth, accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!r.ok) await fail(r, 'the folder lookup');
      const files = ((await json(r)).files as Array<{ id?: string; name?: string; webViewLink?: string }> | undefined) ?? [];
      return files.filter((f) => f.id && String(f.name ?? '').toLowerCase() === name.toLowerCase()).map((f) => ({ id: String(f.id), name: String(f.name), link: f.webViewLink ?? null }));
    },
    async createFolder(name) {
      const url = `${DRIVE_API}/files?fields=id,name,webViewLink`;
      guard(url, 'create folder');
      const metadata = { name, mimeType: FOLDER_MIME };
      assertNoBiometricEgress('rest', metadata, { reason: 'google drive upload: folder metadata' });
      const r = await fetchImpl(url, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(metadata), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!r.ok) await fail(r, 'the new folder');
      const body = await json(r);
      if (!body.id) throw new Error('Google answered without a folder id, so the folder cannot be confirmed');
      return { id: String(body.id), name: String(body.name ?? name), link: (body.webViewLink as string | undefined) ?? null };
    },
    async upload(src, parent, signal) {
      const start = `${DRIVE_UPLOAD}?uploadType=resumable&fields=id,name,size,webViewLink`;
      guard(start, 'upload');
      const mime = mimeTypeFor(src.name);
      const metadata: Record<string, unknown> = { name: src.name };
      if (parent) metadata.parents = [parent.id];
      assertNoBiometricEgress('rest', metadata, { reason: 'google drive upload: file metadata' });
      const session = await fetchImpl(start, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(src.size) },
        body: JSON.stringify(metadata), signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!session.ok) await fail(session, 'the upload');
      const location = session.headers.get('location');
      if (!location || !/^https:\/\/www\.googleapis\.com\/upload\/drive\//.test(location)) throw new Error('Google did not open an upload session, so nothing was sent');
      guard(location, 'upload bytes');
      const body = Readable.toWeb(createReadStream(src.path)) as unknown as ReadableStream<Uint8Array>;
      // A slow link still finishes (50 KB/s floor, at least two minutes); a dead one does not hang the owner's turn forever.
      const putSignal = signal ?? AbortSignal.timeout(Math.max(120_000, Math.ceil(src.size / 50_000) * 1000));
      const put = await fetchImpl(location, { method: 'PUT', headers: { 'content-type': mime, 'content-length': String(src.size) }, body, duplex: 'half', signal: putSignal });
      if (!put.ok) await fail(put, 'the upload');
      const done = await json(put);
      if (!done.id) throw new Error('Google answered without a file id, so the upload cannot be confirmed');
      const bytes = Number(done.size ?? NaN);
      return { id: String(done.id), name: String(done.name ?? src.name), bytes: Number.isFinite(bytes) ? bytes : src.size, link: (done.webViewLink as string | undefined) ?? null, verified: Number.isFinite(bytes) && bytes === src.size };
    },
  };
}

/** The connector route, or why there is none. Reads only (a token, Drive's own "who am I"). */
export async function discoverConnector(tenantId: string, fetchImpl: FetchLike = (url, init) => fetch(url, init as RequestInit)): Promise<DriveRoute | DriveMissing> {
  const t = await connectorToken(tenantId, fetchImpl);
  if ('via' in t) return t;
  if (t.scopes && !t.scopes.some((s) => WRITE_SCOPES.includes(s))) return { via: 'connector', reason: 'read_only' };
  const url = `${DRIVE_API}/about?fields=user(emailAddress)`;
  try { assertInternetAllowed(url, 'google drive upload: account'); } catch { return { via: 'connector', reason: 'offline' }; }
  try {
    const r = await fetchImpl(url, { headers: { authorization: `Bearer ${t.token}`, accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!r.ok) return { via: 'connector', reason: r.status === 401 || r.status === 403 ? 'not_signed_in' : 'unreachable', detail: `about HTTP ${r.status}` };
    const body = await r.json().catch(() => ({})) as { user?: { emailAddress?: string } };
    const account = String(body.user?.emailAddress ?? '').trim().toLowerCase();
    if (!account) return { via: 'connector', reason: 'no_account' };
    return googleConnectorRoute({ token: t.token, account, fetchImpl });
  } catch (error) {
    return { via: 'connector', reason: 'unreachable', detail: error instanceof Error ? error.message : String(error) };
  }
}

// ── Google Drive for desktop (a local synced folder) ───────────────────────────────────────────────────
function inside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export function desktopSyncRoute(input: { account: string; myDrive: string }): DriveRoute {
  const root = input.myDrive;
  const childDir = (name: string) => {
    const safe = name.replace(/[\\/]+/g, '-').trim();
    if (!safe || safe === '.' || safe === '..') throw new Error('That folder name cannot be used');
    const p = join(root, safe);
    if (!inside(p, root)) throw new Error('That folder name leads outside your Drive');
    return p;
  };
  return {
    via: 'desktop',
    account: input.account,
    async findFolders(name) {
      const want = name.toLowerCase();
      const out: DriveFolderRef[] = [];
      const scan = async (dir: string, depth: number) => {
        let entries: import('node:fs').Dirent[];
        try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries.slice(0, 2_000)) {
          if (!e.isDirectory() || e.name.startsWith('.')) continue;
          const p = join(dir, e.name);
          if (e.name.toLowerCase() === want) out.push({ id: p, name: e.name, link: null });
          if (depth < 1) await scan(p, depth + 1);
        }
      };
      await scan(root, 0);
      return out;
    },
    async createFolder(name) {
      const p = childDir(name);
      await mkdir(p, { recursive: false }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
      return { id: p, name: p.split('/').pop() ?? name, link: null };
    },
    async upload(src, parent) {
      const dir = parent ? parent.id : root;
      const realDir = await realpath(dir);
      const realRoot = await realpath(root);
      if (realDir !== realRoot && !inside(realDir, realRoot)) throw new Error('That folder is not inside your Drive folder');
      const dest = join(realDir, src.name);
      if (existsSync(dest)) throw new Error(`there is already a file called ${src.name} in that folder, and I don't overwrite files`);
      await copyFile(src.path, dest, fsConstants.COPYFILE_EXCL);
      const st = await stat(dest);
      return { id: dest, name: src.name, bytes: st.size, link: null, verified: st.size === src.size };
    },
  };
}

/** One route per Google Drive for desktop account on this Mac. */
export async function discoverDesktopSync(home: string): Promise<DriveRoute[]> {
  const base = join(home, 'Library', 'CloudStorage');
  let entries: import('node:fs').Dirent[];
  try { entries = await readdir(base, { withFileTypes: true }); } catch { return []; }
  const routes: DriveRoute[] = [];
  for (const e of entries) {
    const m = /^GoogleDrive-(.+@.+)$/.exec(e.name);
    if (!m) continue;
    const myDrive = join(base, e.name, 'My Drive');
    try { if (!(await stat(myDrive)).isDirectory()) continue; } catch { continue; }
    routes.push(desktopSyncRoute({ account: m[1]!.toLowerCase(), myDrive }));
  }
  return routes;
}

/** Every way to reach Drive from here, best first, and what is missing. */
export function defaultDriveDiscover(home: string): DriveDiscover {
  return async ({ tenantId }) => {
    const missing: DriveMissing[] = [];
    const routes: DriveRoute[] = [];
    const connector = await discoverConnector(tenantId).catch((error): DriveMissing => ({ via: 'connector', reason: 'unreachable', detail: String(error?.message ?? error) }));
    if ('findFolders' in connector) routes.push(connector); else missing.push(connector);
    const desktop = await discoverDesktopSync(home);
    if (desktop.length) routes.push(...desktop); else missing.push({ via: 'desktop', reason: 'not_installed' });
    return { routes, missing };
  };
}
