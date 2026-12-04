// Ship the desktop modules the server imports beside the compiled server.
//
// A server source file may import a self-contained desktop module by relative path — identity-lease.ts takes the
// spotter's keyword builder from desktop/wake-keywords.mjs, so the server and the spotter compile wake names the
// same way. tsc emits server/src/** to dist/server/src/** but never emits desktop/*.mjs, so in the compiled
// server that import pointed at a file that was not there: `npm start` could not boot and the desktop esbuild
// bundle (which bundles from server/dist) failed with Could not resolve "../../../desktop/wake-keywords.mjs".
// This runs after `tsc` (npm postbuild) and copies every desktop/*.mjs a server source imports to the same
// relative place under dist, failing loudly when a referenced module does not exist.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(serverDir, '..');
const srcDir = join(serverDir, 'src');
const distDir = join(serverDir, 'dist');
const IMPORT = /(?:from|import)\s*\(?\s*['"]((?:\.\.\/)+desktop\/[\w.-]+\.mjs)['"]/g;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(?:ts|mts|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

const needed = new Map();
for (const file of walk(srcDir)) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(IMPORT)) {
    const sourceTarget = resolve(dirname(file), m[1]);
    // The compiled file lives at dist/<path of the source relative to the repo root>; the same specifier must
    // resolve from there.
    const compiledFile = join(distDir, relative(repoRoot, file));
    const distTarget = resolve(dirname(compiledFile), m[1]);
    needed.set(distTarget, { sourceTarget, from: relative(repoRoot, file) });
  }
}

let failed = false;
for (const [distTarget, { sourceTarget, from }] of needed) {
  if (!existsSync(sourceTarget)) {
    console.error(`[copy-desktop-shared] ${from} imports ${relative(repoRoot, sourceTarget)}, which does not exist`);
    failed = true;
    continue;
  }
  mkdirSync(dirname(distTarget), { recursive: true });
  copyFileSync(sourceTarget, distTarget);
  console.log(`[copy-desktop-shared] ${relative(repoRoot, sourceTarget)} -> ${relative(serverDir, distTarget)} (imported by ${from})`);
}
if (failed) process.exit(1);
