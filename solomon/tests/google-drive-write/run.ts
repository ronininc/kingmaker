#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  resolveDriveCredentials,
  mimeTypeFor,
  buildMultipartBody,
  safeBoundary,
  uploadFile,
  uploadGeneratedSite,
  type DriveTransport,
} from '../../server/src/runtime/google-drive-write.js';

// "Build these websites out and update my Google Drive accordingly" was at ZERO:
// the only Workspace connector was a demo fixture that never called Google and
// hard-denied its own write operations. These tests are mostly about the honesty
// contract — performedWork must be false unless Google returned a file id.

const ENV = { GOOGLE_DRIVE_ACCESS_TOKEN: 'ya29.test-token' } as NodeJS.ProcessEnv;
const ok = (body: unknown): DriveTransport => async () => ({ status: 200, body });

async function main(): Promise<void> {
  let passed = 0;

  // GD-01: with no token, nothing is attempted and the exact fix is named.
  const none = resolveDriveCredentials({} as NodeJS.ProcessEnv);
  assert.equal(none.ok, false);
  if (!none.ok) {
    assert.match(none.reason, /GOOGLE_DRIVE_ACCESS_TOKEN/);
    assert.match(none.reason, /drive\.file scope/, 'the narrow scope must be named');
    assert.match(none.reason, /Nothing was uploaded/);
  }
  const attempted = await uploadFile({
    fileName: 'index.html', content: '<h1>x</h1>', env: {} as NodeJS.ProcessEnv,
    transport: async () => { throw new Error('TRANSPORT MUST NOT BE CALLED'); },
  });
  assert.equal(attempted.performedWork, false, 'no credentials means no work, and no call');
  console.log('PASS GD-01 with no OAuth token nothing is attempted, and the exact missing config is named');
  passed += 1;

  // GD-02: a real upload reports the file id Google returned.
  let sent: { url: string; headers: Record<string, string>; body?: string | Buffer } | null = null;
  const uploaded = await uploadFile({
    fileName: 'index.html', content: '<h1>hello</h1>', parentFolderId: 'folder123', env: ENV,
    transport: async (req) => {
      sent = req as never;
      return { status: 200, body: { id: 'file_abc', name: 'index.html', webViewLink: 'https://drive.google.com/file/d/file_abc' } };
    },
  });
  assert.equal(uploaded.performedWork, true);
  assert.equal(uploaded.fileId, 'file_abc');
  assert.equal(uploaded.noWorkReason, null, 'a real write has no no-work reason');
  const req = sent as unknown as { headers: Record<string, string>; body: string };
  assert.match(String(req.headers.authorization), /^Bearer ya29\./, 'the OAuth token must be sent as a bearer');
  assert.match(String(req.body), /"parents":\["folder123"\]/, 'the parent folder must be honoured');
  assert.match(String(req.body), /Content-Type: text\/html/, 'the media part carries the real mime type');
  console.log('PASS GD-02 a real upload sends bearer auth, parent folder and correct mime, and returns the file id');
  passed += 1;

  // GD-03: THE FAKE-SUCCESS TRAP. A 2xx with no file id is NOT a success.
  const noId = await uploadFile({ fileName: 'a.html', content: 'x', env: ENV, transport: ok({ ok: true }) });
  assert.equal(noId.performedWork, false, 'a 2xx without a file id must NOT report work done');
  assert.match(String(noId.noWorkReason), /cannot be confirmed/i);
  console.log('PASS GD-03 a 2xx with no file id is reported as NOT done, never as a confirmed upload');
  passed += 1;

  // GD-04: auth failures name the cause rather than reading as a generic error.
  const denied = await uploadFile({
    fileName: 'a.html', content: 'x', env: ENV,
    transport: async () => ({ status: 403, body: { error: { message: 'Insufficient Permission' } } }),
  });
  assert.equal(denied.performedWork, false);
  assert.match(String(denied.noWorkReason), /scope/i);
  assert.match(String(denied.noWorkReason), /Nothing was uploaded/);
  console.log('PASS GD-04 a 401/403 explains the token or scope is the problem, and states nothing was uploaded');
  passed += 1;

  // GD-05: multipart bodies are exact, and the boundary can never collide with
  // content — a collision would silently corrupt the upload.
  assert.equal(safeBoundary('nothing special here'), 'solomon-drive-boundary');
  assert.notEqual(safeBoundary('text containing solomon-drive-boundary inside it'), 'solomon-drive-boundary');
  const body = buildMultipartBody({ name: 'a.txt' }, 'CONTENT', 'text/plain', 'B');
  assert.ok(body.startsWith('--B\r\n'));
  assert.ok(body.includes('\r\nCONTENT\r\n'));
  assert.ok(body.trimEnd().endsWith('--B--'));
  console.log('PASS GD-05 multipart framing is exact and the boundary can never collide with the content');
  passed += 1;

  // GD-06: mime types are real, so Drive renders a site instead of downloading it.
  assert.equal(mimeTypeFor('index.html'), 'text/html');
  assert.equal(mimeTypeFor('styles.css'), 'text/css');
  assert.equal(mimeTypeFor('brand.svg'), 'image/svg+xml');
  assert.equal(mimeTypeFor('data.json'), 'application/json');
  assert.equal(mimeTypeFor('mystery.zzz'), 'application/octet-stream');
  console.log('PASS GD-06 file types map to real mime types, with a safe default');
  passed += 1;

  // GD-07: a whole generated site lands in its own folder.
  const calls: string[] = [];
  const site = await uploadGeneratedSite({
    siteName: 'Acme Platform', env: ENV,
    files: { 'index.html': '<h1>a</h1>', 'styles.css': 'body{}', 'content/brief.json': '{}' },
    transport: async (r) => {
      const parsed = typeof r.body === 'string' && r.body.startsWith('{') ? JSON.parse(r.body) : null;
      if (parsed?.mimeType === 'application/vnd.google-apps.folder') {
        calls.push('folder');
        return { status: 200, body: { id: 'fold_1', name: parsed.name, webViewLink: 'https://drive.google.com/drive/folders/fold_1' } };
      }
      const name = /"name":"([^"]+)"/.exec(String(r.body))?.[1] ?? '?';
      calls.push(name);
      return { status: 200, body: { id: `f_${name}`, name } };
    },
  });
  assert.equal(site.performedWork, true);
  assert.equal(site.uploaded.length, 3);
  assert.equal(site.failed.length, 0);
  assert.equal(calls[0], 'folder', 'the folder must be created before any file');
  assert.ok(site.uploaded.some((u) => u.name === 'content__brief.json'), 'a nested path is preserved in the flattened name');
  console.log(`PASS GD-07 a generated site uploads into its own folder (${site.uploaded.length} files, nested paths preserved)`);
  passed += 1;

  // GD-08: THE ONE THAT MATTERS. A PARTIAL upload is never reported as done.
  // Telling the operator "your site is in Drive" when half of it is missing is
  // the exact lie this runtime exists to prevent.
  const partial = await uploadGeneratedSite({
    siteName: 'Acme', env: ENV,
    files: { 'index.html': 'a', 'styles.css': 'b' },
    transport: async (r) => {
      const parsed = typeof r.body === 'string' && r.body.startsWith('{') ? JSON.parse(r.body) : null;
      if (parsed?.mimeType === 'application/vnd.google-apps.folder') return { status: 200, body: { id: 'fold_1' } };
      if (String(r.body).includes('styles.css')) return { status: 500, body: { error: { message: 'backend error' } } };
      return { status: 200, body: { id: 'f_1', name: 'index.html' } };
    },
  });
  assert.equal(partial.performedWork, false, 'a partial upload must NOT report success');
  assert.match(String(partial.noWorkReason), /PARTIAL: 1 of 2/);
  assert.match(String(partial.noWorkReason), /incomplete/i);
  assert.equal(partial.uploaded.length, 1);
  assert.equal(partial.failed.length, 1);
  assert.match(partial.failed[0]!.reason, /backend error/);
  console.log('PASS GD-08 a partial upload reports PARTIAL with what failed — never "your site is in Drive"');
  passed += 1;

  // GD-09: if the folder cannot be created, no files are uploaded loose.
  const noFolder = await uploadGeneratedSite({
    siteName: 'Acme', env: ENV, files: { 'index.html': 'a' },
    transport: async () => ({ status: 403, body: { error: { message: 'Insufficient Permission' } } }),
  });
  assert.equal(noFolder.performedWork, false);
  assert.equal(noFolder.uploaded.length, 0, 'no file may be uploaded when its folder does not exist');
  assert.match(String(noFolder.noWorkReason), /folder could not be created/i);
  console.log('PASS GD-09 a failed folder aborts the upload rather than scattering loose files in Drive');
  passed += 1;

  // GD-10: an empty site is refused rather than creating an empty folder.
  const empty = await uploadGeneratedSite({ siteName: 'Acme', env: ENV, files: {}, transport: ok({ id: 'x' }) });
  assert.equal(empty.performedWork, false);
  assert.match(String(empty.noWorkReason), /nothing to upload/i);
  console.log('PASS GD-10 an empty site is refused instead of creating an empty folder that looks like success');
  passed += 1;

  console.log(`google drive write PASS (${passed}/10)`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
