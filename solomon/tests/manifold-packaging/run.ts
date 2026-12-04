#!/usr/bin/env tsx
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createResultsHarness } from '../meta-governance/setup.js';

// Proves decision6:manifold-packaging (Codex 3817666108) at the CONFIG level, statically —
// a full packaged boot is out of scope for a unit test.
//
// fabrication-manifold.ts loads the Apache-2.0 manifold-3d WASM CSG kernel lazily via
// require.resolve('manifold-3d/manifold.js') + dynamic import('manifold-3d'). The package ships a
// binary manifold.wasm that esbuild cannot inline. So the packaged desktop build MUST:
//   (1) mark 'manifold-3d' (and the condition-free subpath 'manifold-3d/manifold.js') external in
//       BOTH esbuild passes (server index.mjs + worker.mjs), so it is not bundled; and
//   (2) relocate the WHOLE installed manifold-3d package — INCLUDING manifold.wasm — beside the
//       bundle, into the same server/node_modules the runtime require.resolve expects, reusing the
//       recursive copyRuntimePackage helper (the same one that ships sharp's @img/* binaries), and
//       guarding it as OPTIONAL so a build host without it installed does not hard-fail the build.
//
// This test parses the build module's source + the relocation helper's behavior (per the decision's
// "parse the external array + copy list" option). It does not execute the build.

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..', '..');
const buildScriptPath = join(repoRoot, 'desktop', 'build-desktop-assets.mjs');

function main(): void {
  const h = createResultsHarness('MANIFOLD-3D PACKAGING CONFIG');
  h.start();

  const src = readFileSync(buildScriptPath, 'utf8');

  // Isolate every esbuild external: [ ... ] array literal in the module.
  const externalArrays = [...src.matchAll(/external:\s*\[([\s\S]*?)\]/g)].map((m) => m[1]);
  h.check(
    'MFP-01 module declares at least two esbuild external arrays (server index.mjs + worker.mjs)',
    externalArrays.length >= 2,
    `found ${externalArrays.length} external array literal(s)`,
  );

  const eachHasBare = externalArrays.every((a) => /['"]manifold-3d['"]/.test(a));
  h.check(
    "MFP-02 EVERY esbuild external array marks 'manifold-3d' external (not bundled in either pass)",
    externalArrays.length >= 2 && eachHasBare,
    `bare 'manifold-3d' present in ${externalArrays.filter((a) => /['"]manifold-3d['"]/.test(a)).length}/${externalArrays.length} arrays`,
  );

  const eachHasSubpath = externalArrays.every((a) => /['"]manifold-3d\/manifold\.js['"]/.test(a));
  h.check(
    "MFP-03 EVERY esbuild external array marks the condition-free subpath 'manifold-3d/manifold.js' external",
    externalArrays.length >= 2 && eachHasSubpath,
    `subpath present in ${externalArrays.filter((a) => /['"]manifold-3d\/manifold\.js['"]/.test(a)).length}/${externalArrays.length} arrays`,
  );

  // The relocation: a copyRuntimePackage('manifold-3d', ...) call, marked optional (trailing `true`)
  // so an absent build-host install skips cleanly instead of hard-failing — the sharp @img/* pattern.
  const relocationCall = src.match(/copyRuntimePackage\(\s*['"]manifold-3d['"][^\n]*\)/);
  h.check(
    'MFP-04 relocates manifold-3d via the copyRuntimePackage helper (same helper that ships sharp @img/*)',
    !!relocationCall,
    relocationCall ? relocationCall[0].replace(/\s+/g, ' ').slice(0, 140) : 'no copyRuntimePackage("manifold-3d", ...) call found',
  );

  const relocationIsOptional = !!relocationCall && /,\s*true\s*\)\s*;?\s*$/.test(relocationCall[0].trim());
  h.check(
    'MFP-05 manifold-3d relocation is OPTIONAL-guarded (trailing true) so a build host without it does not hard-fail',
    relocationIsOptional,
    relocationCall ? relocationCall[0].replace(/\s+/g, ' ') : 'n/a',
  );

  // copyRuntimePackage does a recursive whole-package cpSync, so manifold.wasm travels with the copy.
  const helperBody = src.match(/function copyRuntimePackage\([\s\S]*?\n}/);
  const helperCopiesRecursively = !!helperBody && /cpSync\(\s*source\s*,\s*destination\s*,\s*\{\s*recursive:\s*true\s*\}\s*\)/.test(helperBody[0]);
  h.check(
    'MFP-06 copyRuntimePackage relocates the WHOLE package recursively (so manifold.wasm ships with it)',
    helperCopiesRecursively,
    helperCopiesRecursively ? 'cpSync(source, destination, { recursive: true }) present' : 'recursive whole-package copy not found in helper',
  );

  // Ground truth: the installed manifold-3d package actually carries manifold.wasm at its root, so a
  // recursive relocation demonstrably ships the wasm. If the optional package is absent on THIS host,
  // do not fail — the relocation is optional by design (MFP-05); just record it.
  const installedPkg = join(repoRoot, 'server', 'node_modules', 'manifold-3d');
  if (existsSync(join(installedPkg, 'package.json'))) {
    const wasmPresent = existsSync(join(installedPkg, 'manifold.wasm'));
    h.check(
      'MFP-07 installed manifold-3d package carries manifold.wasm at its root (recursive copy => wasm relocates)',
      wasmPresent,
      wasmPresent ? join(installedPkg, 'manifold.wasm') : 'manifold.wasm missing from installed package',
    );
  } else {
    h.check(
      'MFP-07 manifold-3d not installed on this host — optional relocation skips cleanly (config still correct)',
      true,
      'manifold-3d absent; MFP-01..06 prove the config; optional guard (MFP-05) covers absence',
    );
  }

  h.finish();
}

main();
