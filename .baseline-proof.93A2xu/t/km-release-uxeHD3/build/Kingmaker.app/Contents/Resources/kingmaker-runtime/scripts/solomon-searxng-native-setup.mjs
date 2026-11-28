// stand-in for the engine's SearXNG native-setup script
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const SEARXNG_PIN = '12f8b6515ca77c3c3bc1498584950ef5daca1433';
const root = process.env.SOLOMON_SEARXNG_NATIVE_ROOT;
if (process.argv.includes('--dry-run')) { console.log('would: clone SearXNG into ' + root); process.exit(0); }
mkdirSync(root, { recursive: true });
writeFileSync(join(root, 'commit.txt'), SEARXNG_PIN + '\n');
console.log('SearXNG native installed at ' + root);
