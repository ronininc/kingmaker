import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (relativePath) => JSON.parse(readFileSync(join(root, relativePath), 'utf8'));
const read = (relativePath) => readFileSync(join(root, relativePath), 'utf8');

const rootPackage = readJson('package.json');
const serverPackage = readJson('server/package.json');
const serverLock = readJson('server/package-lock.json');
const browserRuntime = read('server/src/runtime/playwright-browser-runtime.ts');
const desktopBuilder = read('desktop/build-desktop-assets.mjs');

assert.equal(rootPackage.workspaces, undefined, 'root is deliberately not an npm workspace; package ownership must be explicit');
assert.match(browserRuntime, /import\(['"]playwright['"]\)/, 'server browser runtime must retain its lazy Playwright import');
assert.equal(serverPackage.dependencies?.playwright, '1.61.1', 'server must own the Playwright runtime it imports');
assert.equal(rootPackage.dependencies?.playwright, serverPackage.dependencies.playwright, 'desktop staging and server runtime must pin one Playwright version');
assert.equal(serverLock.packages?.['']?.dependencies?.playwright, serverPackage.dependencies.playwright, 'server lock root must match the server manifest');
assert.equal(serverLock.packages?.['node_modules/playwright']?.version, serverPackage.dependencies.playwright, 'server lock must contain Playwright');
assert.equal(serverLock.packages?.['node_modules/playwright-core']?.version, serverPackage.dependencies.playwright, 'server lock must contain matching Playwright core');
assert.match(desktopBuilder, /\['playwright', 'playwright-core'\]/, 'desktop builder must relocate both external runtime packages');
assert.match(desktopBuilder, /join\(rootDir, 'server', 'node_modules', packageName\)/, 'desktop builder must copy dependencies from the owning server package');
assert.match(desktopBuilder, /assertExists\(source, `Server \$\{packageName\} runtime dependency`\)/, 'packaging must fail closed when a runtime dependency is missing');

console.log('release dependency closure PASS (10/10)');
