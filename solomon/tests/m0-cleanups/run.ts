// M0 F-cleanups proof (tasks 0.3, 0.4, 0.5)
//
// Gate-sensitivity: each of the three cleanups is asserted such that UNDOING the
// cleanup flips this proof from pass to fail.
//   0.3  Restoring server/src/mobile-backend/adapters/gmail-adapter.ts (re-adding
//        the dead adapter) makes the existence + zero-call-site assertions fail.
//   0.4  Reverting app/src/dashboard/assistantIdentityStore.ts to the hardcoded
//        `|hey\s+solomon` alias makes BOTH the source assertion (matcher contains
//        no name literal) and the behavioural assertion (a renamed identity must
//        NO LONGER answer to "solomon") fail.
//   0.5  Restoring the stale root main.mjs makes the existence assertion fail.
//
// Run from server/ (per M0 convention):
//   node --experimental-sqlite ./node_modules/tsx/dist/cli.mjs ../tests/m0-cleanups/run.ts

import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..'); // worktree root (tests/m0-cleanups -> root)

let passed = 0;
function ok(cond: unknown, msg: string): void {
  assert.ok(cond, msg);
  console.log('  PASS', msg);
  passed += 1;
}

/** grep -rn count, tolerant of grep's exit-1 (no matches) which is the PASS case. */
function grepCount(pattern: string, path: string): number {
  const out = execSync(
    `grep -rn ${JSON.stringify(pattern)} ${JSON.stringify(path)} --include=*.ts 2>/dev/null || true`,
    { encoding: 'utf8' },
  );
  return out.split('\n').filter(Boolean).length;
}

console.log('M0 F-cleanups proof');

async function main(): Promise<void> {
// ---------------------------------------------------------------------------
// 0.3  Dead mobile-backend Gmail adapter is gone and uncalled.
// ---------------------------------------------------------------------------
const gmailAdapter = join(root, 'server/src/mobile-backend/adapters/gmail-adapter.ts');
ok(!existsSync(gmailAdapter), '0.3 dead gmail-adapter.ts is deleted');
ok(grepCount('gmail-adapter', join(root, 'server/src')) === 0, '0.3 no source imports the gmail-adapter path');
ok(grepCount('stageGmailAction', join(root, 'server/src')) === 0, '0.3 stageGmailAction has zero call sites');
ok(grepCount('buildGmailPayload', join(root, 'server/src')) === 0, '0.3 buildGmailPayload has zero call sites');

// ---------------------------------------------------------------------------
// 0.4  Client wake matcher derives from the configured identity, no hardcoded name.
// ---------------------------------------------------------------------------
const storePath = join(root, 'app/src/dashboard/assistantIdentityStore.ts');
const storeSrc = readFileSync(storePath, 'utf8');

// Source-level: the matcher function itself must contain no hardcoded wake name.
const matcherIdx = storeSrc.indexOf('export function matchesAssistantWakePhrase');
ok(matcherIdx >= 0, '0.4 matchesAssistantWakePhrase is present');
const matcherBody = storeSrc.slice(matcherIdx); // last function in the file
ok(!/solomon/i.test(matcherBody), '0.4 wake matcher body contains no hardcoded name literal');

// Behavioural: load the store WITHOUT react (server has no react in node_modules)
// by stubbing ONLY the single react import line — the matcher logic is byte-identical.
const importLine = "import { useSyncExternalStore } from 'react';";
ok(storeSrc.includes(importLine), '0.4 react import line present (stub target)');
const stubbed = storeSrc.replace(
  importLine,
  'const useSyncExternalStore = (_s: any, _g: any, gss: any) => gss();',
);
const tmpFile = join(mkdtempSync(join(tmpdir(), 'm0-wake-')), 'store.ts');
writeFileSync(tmpFile, stubbed, 'utf8');
const mod: any = await import(pathToFileURL(tmpFile).href);

// Default identity ("Hey Solomon") — default behaviour preserved.
ok(mod.matchesAssistantWakePhrase('hey solomon build a site') === true, '0.4 default identity matches "hey solomon"');
ok(mod.matchesAssistantWakePhrase('solomon build a site') === true, '0.4 default identity matches bare "solomon"');
ok(mod.matchesAssistantWakePhrase('please build a site') === false, '0.4 a non-wake transcript does not match');

// Rename — matcher must answer to the NEW name and NOT to the old hardcoded one.
mod.setAssistantIdentityFromWakePhrase('Athena');
ok(mod.matchesAssistantWakePhrase('hey athena build a site') === true, '0.4 renamed identity matches new wake phrase');
ok(mod.matchesAssistantWakePhrase('athena build a site') === true, '0.4 renamed identity matches bare new name');
ok(
  mod.matchesAssistantWakePhrase('hey solomon build a site') === false,
  '0.4 GATE: renamed identity no longer answers to the hardcoded "solomon"',
);

// ---------------------------------------------------------------------------
// 0.5  Stale ROOT main.mjs is gone (and was never referenced).
// ---------------------------------------------------------------------------
const rootMain = join(root, 'main.mjs');
ok(!existsSync(rootMain), '0.5 stale root main.mjs is deleted');

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  main?: string;
  build?: { files?: string[] };
};
const buildFiles: string[] = Array.isArray(pkg.build?.files) ? pkg.build!.files! : [];
const rootReferenced = pkg.main === 'main.mjs' || buildFiles.includes('main.mjs');
ok(!rootReferenced, '0.5 root main.mjs is unreferenced by package.json main/build.files');

console.log(`\nM0 F-cleanups: ${passed} assertions passed`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
