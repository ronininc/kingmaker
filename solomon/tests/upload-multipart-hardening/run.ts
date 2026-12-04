#!/usr/bin/env tsx
/**
 * UPLOAD-MULTIPART-HARDENING — the real /api/upload router survives hostile multipart bodies.
 *
 * multer 1.x (1.4.5-lts.1) let busboy's "Unexpected end of form" escape as an unhandled
 * 'error' event: ONE truncated multipart POST killed the whole Solomon server process
 * (the DoS class fixed in multer 2.x, invisible to `npm audit` because of the -lts prerelease
 * tag). With multer 2 the error reaches the route, which must answer it as a structured,
 * audited, tenant-attributed rejection — and the process, the capacity reservation and the
 * ingress directory must all come out clean so the next legitimate upload still works.
 *
 * Hermetic: an isolated runtime root, the real uploadsRouter on an ephemeral loopback port,
 * raw multipart bodies built by hand. No network beyond 127.0.0.1.
 */
import express from '../../server/node_modules/express/index.js';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-upload-multipart-hardening-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

interface Check { name: string; passed: boolean; detail: string }
const checks: Check[] = [];
function check(name: string, passed: boolean, detail: string): void {
  checks.push({ name, passed, detail });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
}

const BOUNDARY = 'SolomonHardeningBoundary';
const HEADERS = { 'content-type': `multipart/form-data; boundary=${BOUNDARY}`, 'x-tenant-id': 'primary' };

function part(name: string, value: string, filename?: string): string {
  const disposition = filename
    ? `form-data; name="${name}"; filename="${filename}"\r\nContent-Type: text/plain`
    : `form-data; name="${name}"`;
  return `--${BOUNDARY}\r\nContent-Disposition: ${disposition}\r\n\r\n${value}\r\n`;
}

async function postRaw(baseUrl: string, body: string | Uint8Array) {
  const response = await fetch(`${baseUrl}/api/upload`, { method: 'POST', headers: HEADERS, body });
  const text = await response.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* non-JSON answer is itself a failure below */ }
  return { status: response.status, json, text };
}

async function main(): Promise<void> {
  const serverRequire = createRequire(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'server', 'package.json'));
  const multerVersion = String(serverRequire('multer/package.json').version);
  const multerMajor = Number(multerVersion.split('.')[0]);
  check('server resolves multer 2.x (1.x is deprecated with process-crashing DoS advisories)', multerMajor >= 2, `multer@${multerVersion}`);

  const [{ initDb }, { createTenant }, { uploadsRouter, classifyMultipartFailure }, { listFilesForTenant }, { getDataRoot, getLogsDir }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/routes/uploads.js'),
    import('../../server/src/storage/file-catalog.js'),
    import('../../server/src/utils/runtime-paths.js'),
  ]);
  initDb();
  createTenant('primary', 'Primary multipart hardening tenant', 'standard');

  const ingressDir = join(getDataRoot(), 'ingestion-incoming');
  const ingressFiles = () => (existsSync(ingressDir) ? readdirSync(ingressDir) : []);

  const app = express();
  app.use('/api/upload', uploadsRouter);
  const server = await new Promise<import('node:http').Server>((resolveServer) => {
    const instance = app.listen(0, '127.0.0.1', () => resolveServer(instance));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1) Truncated body: a file part whose closing boundary never arrives. On multer 1.x this
    //    request alone terminated the process before any response was written.
    const truncated = await postRaw(baseUrl, `${part('tenantId', 'primary')}--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="cut.txt"\r\nContent-Type: text/plain\r\n\r\nthe body stops here`);
    check(
      'truncated multipart body is a structured 400, not a process crash or an HTML 500',
      truncated.status === 400 && truncated.json?.error === 'UPLOAD_MULTIPART_REJECTED' && truncated.json?.code === 'MULTIPART_MALFORMED' && truncated.json?.ok === false,
      `status=${truncated.status} body=${truncated.text.slice(0, 160)}`,
    );

    // 2) Oversized array index in a field name: multer 2 only bounds it when the route opts in
    //    (limits.fieldArrayIndexLimit); unbounded, `a[999999999]` materializes a huge sparse array.
    const bigIndex = await postRaw(baseUrl, `${part('a[999999999]', 'x')}--${BOUNDARY}--\r\n`);
    check(
      'oversized array-index field name is rejected by the route\'s field limits',
      bigIndex.status === 400 && bigIndex.json?.error === 'UPLOAD_MULTIPART_REJECTED' && bigIndex.json?.code === 'LIMIT_FIELD_ARRAY_INDEX',
      `status=${bigIndex.status} body=${bigIndex.text.slice(0, 160)}`,
    );

    // 3) Over the 50 MB per-file limit: 413 with multer's LIMIT_FILE_SIZE code, partial file removed.
    const oversized = new Uint8Array(50 * 1024 * 1024 + 4096).fill(0x61);
    const head = new TextEncoder().encode(`${part('tenantId', 'primary')}--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="big.txt"\r\nContent-Type: text/plain\r\n\r\n`);
    const tail = new TextEncoder().encode(`\r\n--${BOUNDARY}--\r\n`);
    const bigBody = new Uint8Array(head.length + oversized.length + tail.length);
    bigBody.set(head, 0); bigBody.set(oversized, head.length); bigBody.set(tail, head.length + oversized.length);
    const tooLarge = await postRaw(baseUrl, bigBody);
    check(
      'a file over the 50 MB limit is a structured 413 (LIMIT_FILE_SIZE)',
      tooLarge.status === 413 && tooLarge.json?.error === 'UPLOAD_MULTIPART_REJECTED' && tooLarge.json?.code === 'LIMIT_FILE_SIZE',
      `status=${tooLarge.status} body=${tooLarge.text.slice(0, 160)}`,
    );

    check('rejected multipart bodies leave no transport file in the ingress directory', ingressFiles().length === 0, `ingress=${JSON.stringify(ingressFiles())}`);
    check('rejected multipart bodies catalog nothing', listFilesForTenant('primary').length === 0, `catalog=${listFilesForTenant('primary').length}`);

    // 4) The server is alive AND the per-tenant capacity reservation (1 active upload per tenant)
    //    was released by every rejection — otherwise this would be a 429.
    const form = new FormData();
    form.set('tenantId', 'primary');
    form.set('file', new Blob(['merchant,revenue\r\nAcme,1200\r\n']), 'after-rejections.csv');
    const good = await fetch(`${baseUrl}/api/upload`, { method: 'POST', headers: { 'x-tenant-id': 'primary' }, body: form });
    const goodBody = await good.json() as any;
    // 200/202 = analyzed (promoted or quarantined); 503 = this host has no proven no-network
    // canonicalizer (an honest infrastructure answer). Either proves liveness; 429 would mean a
    // leaked capacity reservation.
    check(
      'a legitimate upload is still analyzed after the hostile ones (process alive, capacity released)',
      [200, 202, 503].includes(good.status) && goodBody?.error !== 'UPLOAD_CAPACITY_BOUNDED' && goodBody?.error !== 'UPLOAD_MULTIPART_REJECTED'
        && (good.status !== 503 || goodBody?.error === 'UPLOAD_ANALYSIS_UNAVAILABLE'),
      `status=${good.status} quarantineStatus=${goodBody?.data?.quarantineStatus ?? goodBody?.error ?? 'n/a'}`,
    );

    // 5) Every rejection is on the audit trail, attributed to the bound tenant, without payload bytes.
    const logFile = join(getLogsDir(), 'solomon.log');
    const auditLines = existsSync(logFile)
      ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } })
        .filter((entry) => entry?.level === 'AUDIT' && entry?.context === 'uploads' && entry?.message === 'Multipart upload rejected before quarantine')
      : [];
    const codes = auditLines.map((entry: any) => entry.meta?.code).sort();
    check(
      'each rejection is audited with the bound tenant and the rejection code',
      auditLines.length === 3 && auditLines.every((entry: any) => entry.meta?.tenantId === 'primary')
        && JSON.stringify(codes) === JSON.stringify(['LIMIT_FIELD_ARRAY_INDEX', 'LIMIT_FILE_SIZE', 'MULTIPART_MALFORMED'])
        && !auditLines.some((entry: any) => JSON.stringify(entry).includes('the body stops here')),
      `audited=${auditLines.length} codes=${codes.join(',')}`,
    );

    // 6) A SERVER-side storage fault while multer writes the transport file (here: the ingress
    //    directory vanished, so diskStorage's open fails with ENOENT; ENOSPC/EACCES/EIO take the
    //    same path) is NOT the client's malformed body: it must be a 5xx UPLOAD_STORAGE_FAILED,
    //    audited with the errno code, and the next upload must work once storage is back.
    const parkedIngress = `${ingressDir}.parked`;
    renameSync(ingressDir, parkedIngress);
    let storageFault: Awaited<ReturnType<typeof postRaw>>;
    try {
      storageFault = await postRaw(baseUrl, `${part('tenantId', 'primary')}${part('file', 'merchant,revenue\r\nAcme,1\r\n', 'fault.csv')}--${BOUNDARY}--\r\n`);
    } finally {
      renameSync(parkedIngress, ingressDir);
    }
    check(
      'a filesystem fault while receiving the file is a 500 UPLOAD_STORAGE_FAILED (errno surfaced), not a client 400 MULTIPART_MALFORMED',
      storageFault.status === 500 && storageFault.json?.ok === false && storageFault.json?.error === 'UPLOAD_STORAGE_FAILED'
        && storageFault.json?.code === 'UPLOAD_STORAGE_FAILED' && storageFault.json?.errno === 'ENOENT',
      `status=${storageFault.status} body=${storageFault.text.slice(0, 200)}`,
    );
    const storageAudit = existsSync(logFile)
      ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } })
        .filter((entry) => entry?.level === 'AUDIT' && entry?.context === 'uploads' && entry?.message === 'Multipart upload failed in server storage before quarantine')
      : [];
    check(
      'the storage fault is audited as a server fault with the tenant and errno code',
      storageAudit.length === 1 && storageAudit[0].meta?.tenantId === 'primary' && storageAudit[0].meta?.code === 'UPLOAD_STORAGE_FAILED' && storageAudit[0].meta?.errno === 'ENOENT',
      `audited=${storageAudit.length} meta=${JSON.stringify(storageAudit[0]?.meta ?? null)}`,
    );
    const recovered = new FormData();
    recovered.set('tenantId', 'primary');
    recovered.set('file', new Blob(['merchant,revenue\r\nAcme,1300\r\n']), 'after-storage-fault.csv');
    const afterFault = await fetch(`${baseUrl}/api/upload`, { method: 'POST', headers: { 'x-tenant-id': 'primary' }, body: recovered });
    const afterFaultBody = await afterFault.json() as any;
    check(
      'uploads work again once storage is back (capacity released after the storage fault)',
      [200, 202, 503].includes(afterFault.status) && afterFaultBody?.error !== 'UPLOAD_CAPACITY_BOUNDED' && afterFaultBody?.error !== 'UPLOAD_STORAGE_FAILED'
        && (afterFault.status !== 503 || afterFaultBody?.error === 'UPLOAD_ANALYSIS_UNAVAILABLE'),
      `status=${afterFault.status} quarantineStatus=${afterFaultBody?.data?.quarantineStatus ?? afterFaultBody?.error ?? 'n/a'}`,
    );

    // 7) Classification table for the faults that cannot be provoked hermetically as root.
    const errnoError = (code: string) => Object.assign(new Error(`${code}: simulated`), { code, errno: -28, syscall: 'write' });
    const table = [
      ['ENOSPC (disk full)', errnoError('ENOSPC'), 507, 'UPLOAD_STORAGE_FAILED'],
      ['EDQUOT (quota)', errnoError('EDQUOT'), 507, 'UPLOAD_STORAGE_FAILED'],
      ['EACCES (permissions)', errnoError('EACCES'), 500, 'UPLOAD_STORAGE_FAILED'],
      ['EIO (device)', errnoError('EIO'), 500, 'UPLOAD_STORAGE_FAILED'],
      ['busboy Malformed part header', new Error('Malformed part header'), 400, 'MULTIPART_MALFORMED'],
      ['busboy Boundary not found', new Error('Multipart: Boundary not found'), 400, 'MULTIPART_MALFORMED'],
      ['busboy Unsupported content type', new Error('Unsupported content type: text/plain'), 400, 'MULTIPART_MALFORMED'],
      ['client aborted (multer)', new Error('Request aborted'), 400, 'UPLOAD_CLIENT_ABORTED'],
      ['client closed (multer)', new Error('Request closed'), 400, 'UPLOAD_CLIENT_ABORTED'],
      ['client socket reset', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -104, syscall: 'read' }), 400, 'UPLOAD_CLIENT_ABORTED'],
      ['unrecognised internal error', new TypeError('cannot read properties of undefined'), 500, 'UPLOAD_RECEIVE_FAILED'],
    ] as const;
    const wrong = table.filter(([, error, status, code]) => {
      const f = classifyMultipartFailure(error);
      return f.status !== status || f.code !== code || (code === 'UPLOAD_STORAGE_FAILED' && (f as { errno?: string }).errno !== (error as { code?: string }).code);
    });
    check('storage errnos are 5xx server faults (ENOSPC/EDQUOT 507); busboy parse errors and client disconnects are client 400s',
      wrong.length === 0, wrong.length ? `misclassified: ${wrong.map(([label]) => label).join(', ')}` : `${table.length} cases`);
  } finally {
    await new Promise<void>((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  }

  // Where no proven no-network canonicalizer exists (Windows), /api/upload answers 503 with the file held in
  // quarantine. Sanctum must say "remains in quarantine", not "Could not reach the source catalog".
  const sanctum = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'app', 'src', 'dashboard', 'components', 'SanctumSection.tsx'), 'utf8');
  check('Sanctum shows a 503 quarantined upload as a quarantine notice, not a catalog error',
    /body\?\.data\?\.quarantineStatus === 'QUARANTINED'\) \{\s*setNotice\(`\$\{file\.name\} remains in quarantine and was not added to Sanctum\./.test(sanctum),
    'SanctumSection onUpload catch');

  const failed = checks.filter((entry) => !entry.passed);
  console.log(`upload multipart hardening: ${checks.length - failed.length}/${checks.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
