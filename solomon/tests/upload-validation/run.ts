#!/usr/bin/env tsx
import express from '../../server/node_modules/express/index.js';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-upload-validation-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  const [{ initDb }, { uploadsRouter }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/routes/uploads.js'),
  ]);
  initDb();

  const app = express();
  app.use('/api/upload', uploadsRouter);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  const address = server.address() as AddressInfo;

  try {
    const form = new FormData();
    form.set('tenantId', 'tenant-that-does-not-exist');
    form.set('file', new Blob(['untrusted upload']), 'rejected.txt');

    const response = await fetch(`http://127.0.0.1:${address.port}/api/upload`, {
      method: 'POST',
      body: form,
    });
    const body = await response.json() as { error?: string };
    const uploadDir = join(runtimeRoot, 'data', 'ingestion-incoming');
    const remainingFiles = readdirSync(uploadDir);

    if (response.status !== 403 || body.error !== 'TENANT_ACCESS_DENIED') {
      throw new Error(`Expected tenant denial, received ${response.status} ${JSON.stringify(body)}`);
    }
    if (remainingFiles.length !== 0) {
      throw new Error(`Rejected upload left files on disk: ${remainingFiles.join(', ')}`);
    }

    console.log('PASS rejected tenant upload is denied and removed from disk');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
