#!/usr/bin/env node
// THE REALITY GATE — the single check that proves the PACKAGED, RUNNING app is real, not just that
// the source compiles. Nothing is "done" until this passes.
//
// WHY THIS EXISTS. Solomon's recurring failure class is the dev↔packaged gap: code passes tsc + unit
// tests + `npm run dev` (which runs straight from source), then breaks ONLY in the packaged app —
// because the packaged app is assembled through a chain of silent-drop points (tsc emit → server/dist
// → esbuild single-file bundle → electron-builder + a HAND-MAINTAINED file allow-list + incremental
// caches). Each stage can quietly lose a new file / import / capability with no build warning, so the
// bug ships invisible and the operator becomes the tester. Real examples this gate would have caught
// at build time instead of on the operator's desk:
//   • desktop/knowledge-provision.mjs imported by main.mjs but absent from build.files → packaged
//     boot crash (ERR_MODULE_NOT_FOUND).  [covered by step 1]
//   • server render-mesh-local dynamically imported → esbuild's single-file `outfile` dropped it →
//     the render route silently fail-closed in the package though it worked in dev.  [step 2]
//   • a bundle that builds + signs cleanly but whose backend never actually serves.  [step 3]
//   • a route that 500s / returns an error the moment it is exercised for real.  [step 4]
//
// It is deliberately a REALITY check, not a marker scan: it BOOTS the packaged app and EXERCISES it,
// because static greps miss esbuild-renamed identifiers and "it compiled" proves nothing about the
// artifact. Exit code is non-zero on ANY failure so it can gate CI and the "done" bar.
//
// Run AFTER a package build (npm run package:mac / package:win / package:linux). Usage: node scripts/solomon-reality-gate.mjs

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import {
  root,
  launchPackagedRuntime,
  stopPackagedRuntime,
  requestJson,
  writeJsonProof,
} from './solomon-packaged-runtime-utils.mjs';
import { missingPackagedAppMessage, resolveRepoPackagedExecutable } from './lib/packaged-executable.mjs';

const failures = [];
const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) failures.push(`${name}: ${detail}`);
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// STEP 1 — DESKTOP MODULE CLOSURE (static; catches the knowledge-provision class)
// Every relative .mjs reached from the desktop entry points must be in the electron-builder
// `build.files` allow-list, or the packaged app crashes on launch before drawing a window.
// ─────────────────────────────────────────────────────────────────────────────
function stepDesktopClosure() {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const allow = new Set((pkg.build?.files ?? []).filter((f) => String(f).endsWith('.mjs')));
  const seen = new Set();
  const queue = ['desktop/main.mjs', 'desktop/preload.mjs'];
  while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    for (const m of readFileSync(abs, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+\.mjs)['"]/g)) {
      queue.push(`desktop/${m[1].replace(/^\.\//, '')}`);
    }
  }
  const missing = [...seen].filter((f) => !allow.has(f) && existsSync(join(root, f)));
  record(
    'desktop module closure',
    missing.length === 0,
    missing.length === 0
      ? `${seen.size} modules reached, all allow-listed`
      : `imported but NOT in build.files (packaged boot would crash): ${missing.join(', ')}`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// STEP 1b — EXTRA-RESOURCES PARITY (static; catches the agent-runtime/knowledge-runtime class)
// extraResources are RESOURCE DIRECTORIES (native runtimes, models, browsers), NOT import-graph
// modules — so the module-closure walk in step 1 structurally cannot see them. run-electron-builder.mjs
// REBUILDS the extraResources list at package time (it must, to existsSync-guard the optional runtimes),
// and that rebuilt list REPLACES package.json's build.extraResources. That silent replace is exactly how
// agent-runtime + knowledge-runtime once vanished from a package: a resource the package.json manifest
// declares got dropped from the wrapper's list with no build warning, so main.mjs resolved it from
// resourcesPath and found nothing. Invariant: every resource package.json declares MUST also be declared
// in run-electron-builder.mjs, so the wrapper can never ship fewer core resources than the manifest.
// (The wrapper may declare MORE — the optional existsSync-guarded runtimes — which is fine.)
// ─────────────────────────────────────────────────────────────────────────────
function stepExtraResourcesParity() {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const manifest = new Set(
    (pkg.build?.extraResources ?? [])
      .map((e) => (typeof e === 'string' ? e : e?.to))
      .filter((to) => typeof to === 'string' && to.length > 0),
  );
  // Parse the resource names the packaging wrapper actually declares. A broader `to:` match is safe:
  // any extra match only ENLARGES the wrapper set, which can never cause a false parity failure.
  const wrapperSrc = readFileSync(join(root, 'desktop', 'run-electron-builder.mjs'), 'utf8');
  const wrapper = new Set([...wrapperSrc.matchAll(/to:\s*'([^']+)'/g)].map((m) => m[1]));
  const dropped = [...manifest].filter((to) => !wrapper.has(to));
  record(
    'extraResources parity (package.json manifest ⊆ run-electron-builder)',
    dropped.length === 0,
    dropped.length === 0
      ? `${manifest.size} manifest resources all declared in the packaging wrapper`
      : `declared in package.json build.extraResources but DROPPED from run-electron-builder.mjs — the packaged app would ship WITHOUT them, silently (the agent-runtime/knowledge-runtime class): ${dropped.join(', ')}`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// STEP 2 — SERVER COMPILE CLOSURE (static; catches the render-mesh class)
// esbuild bundles from server/dist (the tsc EMIT), not from source — and it bundles both static AND
// dynamic (await import) local imports fine, PROVIDED the module exists in dist. The real drop is a
// STALE incremental compile: a newly-added/merged source file that tsc's `.tsbuildinfo` skips never
// lands in dist, so esbuild silently omits it from the bundle and the capability fail-closes at
// runtime (this is exactly how render-mesh-local vanished). So: crawl the server import graph from the
// entry points and assert every reached local module was actually compiled to dist. Robust — file
// existence, no fragile string-marker scan (esbuild minifies + tree-shakes), no type-import confusion.
// ─────────────────────────────────────────────────────────────────────────────
function stepServerClosure() {
  const srcRoot = join(root, 'server', 'src');
  const distRoot = join(root, 'server', 'dist', 'server', 'src');
  if (!existsSync(distRoot)) {
    record('server compile closure', false, `server/dist missing — run build:server (packaging compiles here before bundling)`);
    return;
  }
  const entries = [join(srcRoot, 'index.ts'), join(srcRoot, 'worker', 'sovereign-worker-service.ts')].filter(existsSync);
  const seen = new Set();
  const queue = [...entries];
  // matches static `from './x'`, dynamic `import('./x')`, and type `import('./x').T` — all are edges
  // to a real module that must exist in dist (a type-only module still compiles to a .js).
  const localImport = /(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g;
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    if (!existsSync(f)) continue;
    for (const m of readFileSync(f, 'utf8').matchAll(localImport)) {
      const spec = m[1].replace(/\.js$/, '');
      const abs = resolve(dirname(f), spec);
      const ts = existsSync(`${abs}.ts`) ? `${abs}.ts` : existsSync(join(abs, 'index.ts')) ? join(abs, 'index.ts') : null;
      if (ts) queue.push(ts);
    }
  }
  const missing = [];
  for (const ts of seen) {
    const rel = relative(srcRoot, ts).replace(/\.ts$/, '.js');
    if (!existsSync(join(distRoot, rel))) missing.push(relative(root, ts));
  }
  record(
    'server compile closure',
    missing.length === 0,
    missing.length === 0
      ? `${seen.size} reachable server modules all compiled to dist`
      : `reachable server modules NOT compiled to dist (stale incremental build → dropped from the packaged bundle at runtime): ${missing.join(', ')} — delete server/**/*.tsbuildinfo and rebuild`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// STEP 3 + 4 — LIVE: boot the packaged app, prove health, exercise a real route.
// ─────────────────────────────────────────────────────────────────────────────
async function stepLive(port) {
  let runtime = null;
  try {
    runtime = await launchPackagedRuntime({ runtimeSource: 'current-package', port, timeoutMs: 150000 });
    record('packaged boot + health', true, `backend serving ${runtime.baseUrl}/api/health`);
  } catch (error) {
    record('packaged boot + health', false, String(error?.message ?? error).slice(0, 500));
    return;
  }
  try {
    // A deterministic query — a real end-to-end turn through the packaged answer engine that must
    // return a real answer, not a 500 or an error envelope.
    const r = await requestJson(runtime.baseUrl, '/api/evaluate', {
      method: 'POST',
      body: { query: 'what is 2 plus 2', tenantId: 'primary' },
      timeoutMs: 45000,
    });
    const answered = r.ok && r.body && !r.body.error;
    record('exercise: typed /api/evaluate turn', answered, answered ? `HTTP ${r.status}, real response body` : `HTTP ${r.status} ${JSON.stringify(r.body?.error ?? r.text?.slice(0, 120) ?? '')}`);
  } catch (error) {
    record('exercise: typed /api/evaluate turn', false, String(error?.message ?? error).slice(0, 300));
  } finally {
    try { await stopPackagedRuntime(runtime); } catch { /* best-effort teardown */ }
  }
}

async function main() {
  console.log('\n=== SOLOMON REALITY GATE — is the PACKAGED, running app real? ===\n');
  const port = Number(process.env.SOLOMON_REALITY_GATE_PORT ?? 3011);
  // --static-only runs just the closure checks (no packaged boot). Used as the fast, reliable
  // per-PR gate: closure catches the classes that actually shipped broken (missing packaged module,
  // uncompiled server module) without needing a built .app or a display, so it can't false-fail on
  // Electron-in-CI quirks. The full boot+exercise runs on the packaged-build job.
  const staticOnly = process.argv.includes('--static-only') || process.env.SOLOMON_REALITY_GATE_STATIC_ONLY === '1';

  stepDesktopClosure();
  stepExtraResourcesParity();
  stepServerClosure();

  // Host/env-bound prerequisite for the LIVE boot: the packaged Solomon executable must
  // exist (produced by the deferred packaged build). The static closure checks above are
  // real and still FAIL on genuine defects, but the packaged boot+exercise cannot run
  // without a packaged app. When the executable is absent and every static closure check
  // passed, the packaged-boot step did NOT run — honestly self-skip the whole gate
  // (exit 2 = SKIP, see tests/run-all-status.ts) so the matrix reports DEFERRED rather
  // than a fake PASS (claiming the packaged app is real) or an inflated FAIL.
  // Per-host layout: linux-unpacked/solomon, win-unpacked/Solomon.exe, mac-arm64 or mac/Solomon.app.
  const packaged = resolveRepoPackagedExecutable(root);
  const packagedAppPresent = packaged.exists;
  let liveDeferred = false;
  if (staticOnly) {
    console.log('  ⊘ packaged boot + exercise skipped (--static-only)');
  } else if (!packagedAppPresent) {
    console.log(`  ⊘ packaged boot + exercise skipped — ${missingPackagedAppMessage(packaged)} to exercise the live gate`);
    liveDeferred = true;
  } else {
    await stepLive(port);
  }

  const passed = results.filter((r) => r.ok).length;
  if (liveDeferred && failures.length === 0) {
    console.log(`\n=== REALITY GATE: DEFERRED (${passed}/${results.length} static closure checks passed; packaged boot needs a packaged build) ===`);
    try { writeJsonProof('.test-runtime/proofs/reality-gate.json', { status: 'REALITY_GATE_DEFERRED_PACKAGED_BUILD_ABSENT', results, at: undefined }); } catch { /* proof best-effort */ }
    process.exit(2);
  }
  console.log(`\n=== REALITY GATE: ${failures.length === 0 ? 'PASS' : 'FAIL'} (${passed}/${results.length}) ===`);
  try { writeJsonProof('.test-runtime/proofs/reality-gate.json', { status: failures.length === 0 ? 'REALITY_GATE_PASS' : 'REALITY_GATE_FAIL', results, at: undefined }); } catch { /* proof best-effort */ }
  if (failures.length > 0) {
    console.log('\nThe packaged app is NOT real yet:');
    for (const f of failures) console.log(`  • ${f}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('reality-gate crashed:', error?.stack ?? error);
  process.exit(1);
});
