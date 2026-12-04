import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const baseUrl = String(process.env.SOLOMON_OPENALEPH_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const email = 'solomon@local';
const foreignId = 'solomon_sovereign_knowledge';

function docker(container, args) {
  return execFileSync('docker', ['exec', container, ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function findApiKey() {
  return docker('openaleph-postgres-1', ['psql', '-U', 'aleph', '-d', 'aleph', '-Atc', `SELECT api_key FROM role WHERE foreign_id='password:${email}' LIMIT 1;`]);
}

let apiKey = findApiKey();
if (!apiKey) {
  const output = docker('openaleph-api-1', ['aleph', 'createuser', email, '--name', 'Solomon Local Runtime', '--admin']);
  apiKey = output.match(/API Key:\s*(\S+)/)?.[1] ?? findApiKey();
}
if (!apiKey) throw new Error('OPENALEPH_LOCAL_API_KEY_NOT_CREATED');

const headers = { authorization: apiKey, 'content-type': 'application/json' };
const existingResponse = await fetch(`${baseUrl}/api/2/collections?q=${encodeURIComponent('Solomon Sovereign Knowledge')}`, { headers });
if (!existingResponse.ok) throw new Error(`OPENALEPH_COLLECTION_QUERY_HTTP_${existingResponse.status}`);
const existing = await existingResponse.json();
let collection = Array.isArray(existing.results) ? existing.results.find((item) => item.foreign_id === foreignId) : null;
if (!collection) {
  const createResponse = await fetch(`${baseUrl}/api/2/collections`, {
    method: 'POST', headers,
    body: JSON.stringify({ foreign_id: foreignId, label: 'Solomon Sovereign Knowledge' }),
  });
  if (!createResponse.ok) throw new Error(`OPENALEPH_COLLECTION_CREATE_HTTP_${createResponse.status}:${(await createResponse.text()).slice(0, 300)}`);
  collection = await createResponse.json();
}
if (!collection?.id) throw new Error('OPENALEPH_COLLECTION_ID_MISSING');

const ingestForm = new FormData();
ingestForm.append('file', new Blob([
  '# Solomon sovereign knowledge bootstrap\n\nThis locally generated document proves the governed OpenAleph ingestion queue is connected to Solomon.\n',
], { type: 'text/markdown' }), 'solomon-bootstrap.md');
ingestForm.append('meta', JSON.stringify({ foreign_id: 'solomon_bootstrap_document', title: 'Solomon sovereign knowledge bootstrap' }));
const ingestResponse = await fetch(`${baseUrl}/api/2/collections/${collection.id}/ingest`, { method: 'POST', headers: { authorization: apiKey }, body: ingestForm });
if (!ingestResponse.ok) throw new Error(`OPENALEPH_INGEST_HTTP_${ingestResponse.status}:${(await ingestResponse.text()).slice(0, 300)}`);
const ingestReceipt = await ingestResponse.json();
if (!ingestReceipt?.id) throw new Error('OPENALEPH_INGEST_RECEIPT_MISSING');

function upsertEnv(path, values) {
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/) : [];
  const keys = new Set(Object.keys(values));
  const kept = lines.filter((line) => !keys.has(line.split('=', 1)[0]));
  for (const [key, value] of Object.entries(values)) kept.push(`${key}=${value}`);
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, `${kept.filter(Boolean).join('\n')}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

upsertEnv(join(root, '.env'), {
  SOLOMON_OPENALEPH_URL: baseUrl,
  SOLOMON_OPENALEPH_API_KEY: apiKey,
  SOLOMON_OPENALEPH_COLLECTION_ID: String(collection.id),
});

const proofDir = join(root, '.test-runtime', 'proofs');
mkdirSync(proofDir, { recursive: true });
const proof = {
  status: 'OPENALEPH_LOCAL_BOOTSTRAP_PASS',
  baseUrl,
  collectionId: String(collection.id),
  collectionForeignId: foreignId,
  apiKeyHash: createHash('sha256').update(apiKey).digest('hex'),
  ingestReceiptId: String(ingestReceipt.id),
  workers: ['openaleph-worker-1', 'openaleph-ingest-1', 'openaleph-analyze-1'],
  completedAt: new Date().toISOString(),
};
writeFileSync(join(proofDir, 'openaleph-local-bootstrap.json'), `${JSON.stringify(proof, null, 2)}\n`);
console.log(JSON.stringify({ status: proof.status, collectionId: proof.collectionId, ingestReceiptId: proof.ingestReceiptId, workers: proof.workers }));
