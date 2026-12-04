// GOOGLE DRIVE WRITE LANE — actually putting files in the operator's Drive.
//
// The founder asked for "build these websites out and update my Google Drive
// accordingly". Until now that was at ZERO, not partial: the only Workspace
// connector is a DEMO fixture (transport NONE_DEMO_FIXTURE) that never calls
// Google, declares upload and share operations, and then hard-denies them. It
// could not have written a byte.
//
// ── WHAT THIS IS ALLOWED TO DO, AND WHY THAT IS NARROW ───────────────────────
//
// The runtime's egress doctrine is inbound-only for RESEARCH: pull information,
// never push customer data. A Drive write is the deliberate exception — it pushes
// the operator's OWN artifacts into the operator's OWN Drive, on the operator's
// instruction. That is business-ops, not research, and it is exactly the "verified
// connector" lane the doctrine carves out.
//
// The danger is that a general "upload arbitrary bytes to an external service"
// primitive is a ready-made exfiltration path. So this lane is deliberately
// narrow: it uploads artifacts Solomon itself GENERATED (a built site, a report),
// to a named folder, and every call records what left. It is not a file-system
// bridge and must never become one.
//
// ── FAIL HONESTLY, NOT SILENTLY ──────────────────────────────────────────────
//
// Without OAuth credentials this does nothing and says exactly what is missing.
// It never reports a write it did not perform: `performed_work` is false unless
// Google returned a file id. The connector model already makes that the field to
// gate on, and this honours it.

import { assertInternetAllowed } from './internet-governance.js';
import { assertNoBiometricEgress } from './egress-firewall.js';

export interface DriveCredentials {
  accessToken: string;
}

export type DriveConfigResult =
  | { ok: true; credentials: DriveCredentials }
  | { ok: false; reason: string };

/**
 * Resolve Drive credentials. Google Drive requires OAuth — there is no API-key
 * path — so the absence of a token is a configuration fact to report, never
 * something to work around.
 */
export function resolveDriveCredentials(env: NodeJS.ProcessEnv = process.env): DriveConfigResult {
  const token = String(env.GOOGLE_DRIVE_ACCESS_TOKEN ?? '').trim();
  if (!token) {
    return {
      ok: false,
      reason: 'GOOGLE_DRIVE_ACCESS_TOKEN is not set. Google Drive has no API-key path — it requires an OAuth access token with the drive.file scope, which only grants access to files this application itself creates. Nothing was uploaded.',
    };
  }
  return { ok: true, credentials: { accessToken: token } };
}

// ── Transport ────────────────────────────────────────────────────────────────

export interface DriveRequest {
  url: string;
  method: 'GET' | 'POST' | 'PATCH';
  headers: Record<string, string>;
  body?: string | Buffer;
}

export interface DriveResponse {
  status: number;
  body: unknown;
}

export type DriveTransport = (req: DriveRequest) => Promise<DriveResponse>;

const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink';
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';

const defaultTransport: DriveTransport = async (req) => {
  // The operator's Online Mode switch governs this lane too.
  assertInternetAllowed(req.url, 'google drive write');
  // Biometric backstop: a Drive write is the deliberate egress exception, but it still
  // may NOT carry a voiceprint — an uploaded file body is exactly where a speaker
  // embedding could ride out. Guard the outbound body before it reaches Google.
  assertNoBiometricEgress('rest', req.body, { reason: 'google drive write' });
  const response = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body as never });
  const text = await response.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* keep the raw text for the error path */ }
  return { status: response.status, body };
};

// ── Results ──────────────────────────────────────────────────────────────────

export interface DriveWriteResult {
  /** FALSE means nothing reached Google. The field to gate on. */
  performedWork: boolean;
  /** Why nothing happened. Null only once a real write succeeded. */
  noWorkReason: string | null;
  fileId?: string;
  fileName?: string;
  webViewLink?: string;
}

export interface DriveFolderResult extends DriveWriteResult {
  folderId?: string;
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** MIME type from a filename. Drive stores what it is told, so this must be right. */
export function mimeTypeFor(fileName: string): string {
  const ext = String(fileName ?? '').toLowerCase().split('.').pop() ?? '';
  const map: Record<string, string> = {
    html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript',
    json: 'application/json', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv',
    svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    pdf: 'application/pdf', xml: 'application/xml', webmanifest: 'application/manifest+json',
  };
  return map[ext] ?? 'application/octet-stream';
}

/**
 * Build a Drive multipart upload body. Drive's multipart/related format is
 * exacting: metadata part, then media part, then the closing boundary.
 */
export function buildMultipartBody(
  metadata: Record<string, unknown>,
  content: string,
  mimeType: string,
  boundary: string,
): string {
  return [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${mimeType}`,
    '',
    content,
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

/**
 * A boundary that cannot appear in the content. Deterministic given the content,
 * so the same upload produces the same request — a randomly-generated boundary
 * that happened to collide would silently corrupt the upload.
 */
export function safeBoundary(content: string): string {
  let boundary = 'solomon-drive-boundary';
  let suffix = 0;
  while (content.includes(boundary)) { suffix += 1; boundary = `solomon-drive-boundary-${suffix}`; }
  return boundary;
}

export interface UploadInput {
  fileName: string;
  content: string;
  /** Drive folder id to place the file in. */
  parentFolderId?: string;
  transport?: DriveTransport;
  env?: NodeJS.ProcessEnv;
}

/** Upload one generated artifact. */
export async function uploadFile(input: UploadInput): Promise<DriveWriteResult> {
  const config = resolveDriveCredentials(input.env);
  if (!config.ok) return { performedWork: false, noWorkReason: config.reason };

  const fileName = String(input.fileName ?? '').trim();
  if (!fileName) return { performedWork: false, noWorkReason: 'No file name was given, so nothing was uploaded.' };

  const transport = input.transport ?? defaultTransport;
  const mimeType = mimeTypeFor(fileName);

  // Biometric backstop on the RAW file content, BEFORE multipart serialization. The guard in
  // defaultTransport runs on the assembled multipart/related body, which is framed with
  // "--boundary" lines and does NOT JSON-parse — that silently disables the keyless-vector
  // shape backstop, so a bare ~512-float voiceprint uploaded AS A FILE would slip through
  // (and a caller may supply its OWN transport, bypassing the defaultTransport guard entirely).
  // The file content itself round-trips as JSON, so scan it here. Reported as an honest
  // no-work refusal — never a throw out of uploadFile — matching every other failure path.
  try {
    assertNoBiometricEgress('rest', input.content, { reason: 'google drive write (file content)' });
  } catch (error) {
    return { performedWork: false, noWorkReason: error instanceof Error ? error.message : String(error) };
  }

  const boundary = safeBoundary(input.content);
  const metadata: Record<string, unknown> = { name: fileName, mimeType };
  if (input.parentFolderId) metadata.parents = [input.parentFolderId];

  let response: DriveResponse;
  try {
    response = await transport({
      url: DRIVE_UPLOAD_URL,
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.credentials.accessToken}`,
        'content-type': `multipart/related; boundary=${boundary}`,
      },
      body: buildMultipartBody(metadata, input.content, mimeType, boundary),
    });
  } catch (error) {
    return { performedWork: false, noWorkReason: `The upload failed before Google answered: ${error instanceof Error ? error.message : String(error)}` };
  }

  if (response.status < 200 || response.status >= 300) {
    const message = (response.body as { error?: { message?: string } } | undefined)?.error?.message ?? `HTTP ${response.status}`;
    return {
      performedWork: false,
      noWorkReason: response.status === 401 || response.status === 403
        ? `Google refused the upload (${message}). The access token is missing, expired, or lacks the drive.file scope. Nothing was uploaded.`
        : `Google rejected the upload: ${message}. Nothing was uploaded.`,
    };
  }

  const body = response.body as { id?: string; name?: string; webViewLink?: string } | undefined;
  if (!body?.id) {
    // A 2xx with no file id is NOT a success — reporting one would be exactly the
    // fake-success this codebase exists to prevent.
    return { performedWork: false, noWorkReason: 'Google returned success but no file id, so the upload cannot be confirmed. Treating it as not done.' };
  }

  return { performedWork: true, noWorkReason: null, fileId: body.id, fileName: body.name ?? fileName, webViewLink: body.webViewLink };
}

export interface FolderInput {
  name: string;
  parentFolderId?: string;
  transport?: DriveTransport;
  env?: NodeJS.ProcessEnv;
}

/** Create a folder to hold a generated site or report. */
export async function createFolder(input: FolderInput): Promise<DriveFolderResult> {
  const config = resolveDriveCredentials(input.env);
  if (!config.ok) return { performedWork: false, noWorkReason: config.reason };

  const name = String(input.name ?? '').trim();
  if (!name) return { performedWork: false, noWorkReason: 'No folder name was given, so no folder was created.' };

  const transport = input.transport ?? defaultTransport;
  const metadata: Record<string, unknown> = { name, mimeType: FOLDER_MIME };
  if (input.parentFolderId) metadata.parents = [input.parentFolderId];

  let response: DriveResponse;
  try {
    response = await transport({
      url: `${DRIVE_FILES_URL}?fields=id,name,webViewLink`,
      method: 'POST',
      headers: { authorization: `Bearer ${config.credentials.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(metadata),
    });
  } catch (error) {
    return { performedWork: false, noWorkReason: `Creating the folder failed before Google answered: ${error instanceof Error ? error.message : String(error)}` };
  }

  if (response.status < 200 || response.status >= 300) {
    const message = (response.body as { error?: { message?: string } } | undefined)?.error?.message ?? `HTTP ${response.status}`;
    return { performedWork: false, noWorkReason: `Google rejected the folder creation: ${message}. Nothing was created.` };
  }

  const body = response.body as { id?: string; name?: string; webViewLink?: string } | undefined;
  if (!body?.id) return { performedWork: false, noWorkReason: 'Google returned success but no folder id, so the folder cannot be confirmed.' };

  return { performedWork: true, noWorkReason: null, folderId: body.id, fileId: body.id, fileName: body.name ?? name, webViewLink: body.webViewLink };
}

// ── The actual use case ──────────────────────────────────────────────────────

export interface SiteUploadResult {
  /** TRUE only when EVERY file landed. A partial upload is not a success. */
  performedWork: boolean;
  noWorkReason: string | null;
  folderId?: string;
  folderLink?: string;
  uploaded: Array<{ name: string; fileId: string }>;
  failed: Array<{ name: string; reason: string }>;
}

/**
 * Put a generated site into Drive: one folder, then every file.
 *
 * Partial success is reported as PARTIAL, never as done. An operator told "your
 * site is in Drive" who finds half a site there has been lied to, and the whole
 * point of this runtime is that they can trust what it reports.
 */
export async function uploadGeneratedSite(input: {
  siteName: string;
  files: Record<string, string>;
  parentFolderId?: string;
  transport?: DriveTransport;
  env?: NodeJS.ProcessEnv;
}): Promise<SiteUploadResult> {
  const config = resolveDriveCredentials(input.env);
  if (!config.ok) return { performedWork: false, noWorkReason: config.reason, uploaded: [], failed: [] };

  const names = Object.keys(input.files ?? {});
  if (names.length === 0) {
    return { performedWork: false, noWorkReason: 'The site has no files, so there was nothing to upload.', uploaded: [], failed: [] };
  }

  const folder = await createFolder({ name: input.siteName, parentFolderId: input.parentFolderId, transport: input.transport, env: input.env });
  if (!folder.performedWork || !folder.folderId) {
    return { performedWork: false, noWorkReason: `The folder could not be created, so no files were uploaded. ${folder.noWorkReason ?? ''}`.trim(), uploaded: [], failed: [] };
  }

  const uploaded: Array<{ name: string; fileId: string }> = [];
  const failed: Array<{ name: string; reason: string }> = [];

  for (const name of names) {
    // Drive has no nested paths in a single upload; a file at "content/brief.json"
    // is flattened with its path preserved in the name so nothing is lost or
    // silently collides.
    const flatName = name.replace(/\//g, '__');
    const result = await uploadFile({
      fileName: flatName,
      content: input.files[name] ?? '',
      parentFolderId: folder.folderId,
      transport: input.transport,
      env: input.env,
    });
    if (result.performedWork && result.fileId) uploaded.push({ name: flatName, fileId: result.fileId });
    else failed.push({ name: flatName, reason: result.noWorkReason ?? 'unknown failure' });
  }

  return {
    performedWork: failed.length === 0,
    noWorkReason: failed.length === 0
      ? null
      : `PARTIAL: ${uploaded.length} of ${names.length} file(s) uploaded. ${failed.length} failed and the site in Drive is incomplete.`,
    folderId: folder.folderId,
    folderLink: folder.webViewLink,
    uploaded,
    failed,
  };
}
