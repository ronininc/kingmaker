#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const source = String(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '').trim()
  || join(os.homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'playwright-browsers');
const target = join(root, 'desktop', 'build', 'playwright-browsers');
if (!existsSync(source)) throw new Error(`Managed Playwright browser runtime is absent: ${source}`);
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
const runtimeEntries = readdirSync(source).filter((name) => name.startsWith('chromium_headless_shell-') || name.startsWith('ffmpeg-'));
if (!runtimeEntries.some((name) => name.startsWith('chromium_headless_shell-'))) throw new Error('Pinned Playwright headless shell is absent.');
for (const name of runtimeEntries) cpSync(join(source, name), join(target, name), { recursive: true });
const packageVersion = JSON.parse(await import('node:fs/promises').then(({ readFile }) => readFile(join(root, 'node_modules', 'playwright', 'package.json'), 'utf8'))).version;
const manifest = {
  schemaVersion: 'solomon-playwright-runtime-v1', stagedAt: new Date().toISOString(), playwrightVersion: packageVersion,
  source: 'managed pinned runtime', browserRoot: 'playwright-browsers', included: runtimeEntries,
  disclosure: 'Isolated Chromium headless shell for governed observation and evidence capture. The Gatekeeper-incompatible full Chromium app is excluded. Persistent profiles and silent writes are disabled.',
};
const body = `${JSON.stringify(manifest, null, 2)}\n`;
writeFileSync(join(target, 'solomon-runtime-manifest.json'), body);
writeFileSync(join(target, 'solomon-runtime-manifest.json.sha256'), `${createHash('sha256').update(body).digest('hex')}  solomon-runtime-manifest.json\n`);
console.log(`[browser-runtime] staged Playwright ${packageVersion} browsers at ${target}`);
