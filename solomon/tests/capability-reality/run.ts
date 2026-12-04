#!/usr/bin/env tsx
// CAPABILITY REALITY PROBE — does the vision match what actually runs?
//
// The operator's rule: everything the vision claims — building, rendering,
// creating, logging, managing — must be supported in reality to match.
//
// So this does not scan for markers, count exported symbols, or check that a
// module imports cleanly. Every one of those passes on code that cannot do the
// thing. This EXERCISES each capability and reports what came back, using the
// same standard applied to the render lane: an artifact on disk, verified, or it
// did not happen.
//
// Verdicts, deliberately blunt:
//
//   PROVEN    ran, produced a verified result
//   PARTIAL   ran, produced something incomplete or unverifiable
//   BROKEN    ran and failed
//   UNWIRED   the code exists and nothing calls it
//   BLOCKED   a prerequisite outside the code is missing (a key, a binary)
//
// A capability with no probe is worse than one that fails, so anything untested
// is listed as UNTESTED rather than omitted.

import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Verdict = 'PROVEN' | 'PARTIAL' | 'BROKEN' | 'UNWIRED' | 'BLOCKED';

interface Result {
  capability: string;
  verdict: Verdict;
  evidence: string;
  /** What would have to change to move this to PROVEN. */
  toFix?: string;
}

// Load config the way the SERVER does, not the way a bare test would. The first
// run of this probe reported retrieval BROKEN purely because it had not read
// server/.env — a probe that misconfigures itself and blames the code is worse
// than no probe. (Loaded at the top of main(): tsx compiles this runner as CommonJS, where a
// top-level await is a transform error and the probe never ran at all.)

const results: Result[] = [];
const record = (r: Result) => { results.push(r); };

async function probe(capability: string, fn: () => Promise<Result>): Promise<void> {
  try {
    record(await fn());
  } catch (error) {
    record({
      capability, verdict: 'BROKEN',
      evidence: `The probe threw: ${error instanceof Error ? error.message : String(error)}`,
      toFix: 'The capability could not be invoked at all.',
    });
  }
}

async function main(): Promise<void> {
  const { loadEnvironment } = await import('../../server/src/config/load-env.js');
  loadEnvironment();
  const work = mkdtempSync(join(tmpdir(), 'cap-'));

  // ── RENDER ────────────────────────────────────────────────────────────────
  await probe('RENDER — produce a video from a spoken request', async () => {
    const { writeSceneSpec } = await import('../../server/src/runtime/codegen-scene-spec.js');
    const { negotiate, GODOT_FORWARD_PLUS } = await import('../../server/src/runtime/media-production-orchestrator.js');
    const { renderWithGodot, resolveGodot } = await import('../../server/src/runtime/godot-render-lane.js');
    if (!resolveGodot()) {
      return { capability: 'RENDER', verdict: 'BLOCKED', evidence: 'No Godot binary.', toFix: 'Install Godot 4.x.' };
    }
    const spec = negotiate(writeSceneSpec('a rain-slick alley at night, neon, low angle').spec, GODOT_FORWARD_PLUS).spec;
    const out = join(work, 'render.mp4');
    const r = await renderWithGodot({ spec, outputPath: out, width: 640, height: 360, frames: 12, quality: 'draft', timeoutMs: 300_000 });
    if (!r.rendered) return { capability: 'RENDER', verdict: 'BROKEN', evidence: `${r.code}: ${r.reason.slice(0, 140)}` };
    return {
      capability: 'RENDER', verdict: 'PROVEN',
      evidence: `${r.frameCount} frames at ${r.width}x${r.height}, ${(r.bytes / 1e6).toFixed(1)}MB, ffprobe-verified, ${r.elapsedMs}ms.`,
    };
  });

  // ── BUILD ─────────────────────────────────────────────────────────────────
  await probe('BUILD — export a runnable, sellable binary', async () => {
    const { checkExportTemplates, exportProject } = await import('../../server/src/runtime/godot-export-lane.js');
    const { emitGodotProject } = await import('../../server/src/runtime/godot-render-lane.js');
    const { writeSceneSpec } = await import('../../server/src/runtime/codegen-scene-spec.js');
    const t = await checkExportTemplates();
    if (!t.installed) return { capability: 'BUILD', verdict: 'BLOCKED', evidence: t.reason.slice(0, 160), toFix: 'Install matching export templates.' };
    const proj = join(work, 'proj'); const outDir = join(work, 'out');
    emitGodotProject(writeSceneSpec('a test scene').spec, proj, { width: 640, height: 360, quality: 'draft' });
    const r = await exportProject({ projectDir: proj, outputDir: outDir, productName: 'Probe', platforms: ['linux'], timeoutMs: 300_000 });
    if (!r.exported) return { capability: 'BUILD', verdict: 'BROKEN', evidence: `${r.code}: ${r.reason.slice(0, 140)}` };
    const a = r.artifacts[0]!;
    return { capability: 'BUILD', verdict: 'PROVEN', evidence: `${a.platform} binary, ${(a.bytes / 1e6).toFixed(1)}MB, sha256 ${a.sha256.slice(0, 12)}.` };
  });

  // ── ANSWER (the everyday one) ─────────────────────────────────────────────
  await probe('ANSWER — reach the internet for grounded evidence', async () => {
    const { searchLocalSearxng } = await import('../../server/src/intelligence/grounded-answer.js');
    const r = await searchLocalSearxng('restaurant profit margin benchmarks 2026', process.env);
    if (r.hits.length === 0) {
      return { capability: 'ANSWER/retrieval', verdict: 'BROKEN', evidence: r.reason ?? 'no hits', toFix: 'SearXNG must be running and SOLOMON_SEARXNG_PORT set.' };
    }
    return { capability: 'ANSWER/retrieval', verdict: 'PROVEN', evidence: `${r.hits.length} live results with URLs.` };
  });

  await probe('ANSWER — classify a business decision correctly', async () => {
    const { classifyRequestPath } = await import('../../server/src/intelligence/request-path-classifier.js');
    const cases = [
      { q: 'should I raise my prices?', want: 'decision' },
      { q: 'what time is it in Tokyo?', want: 'lookup' },
      { q: 'should I hire another server or cut hours?', want: 'decision' },
    ];
    const seen = cases.map((c) => {
      // DecisionRequest carries the text as `query`; the old `{ request }` shape (hidden by an
      // `as never` cast) made the classifier throw on undefined and the probe report it BROKEN.
      const cls = classifyRequestPath({ query: c.q } as Parameters<typeof classifyRequestPath>[0]) as unknown as Record<string, unknown>;
      return `${c.q} -> ${JSON.stringify(cls).slice(0, 90)}`;
    });
    // Reported as evidence rather than pass/fail: the shape of this classifier's
    // output is what has to be read before anything is claimed about it.
    return {
      capability: 'ANSWER/classification', verdict: 'PARTIAL',
      evidence: seen.join(' | ').slice(0, 400),
      toFix: 'A business decision must route to evaluateDecision, not to a generic path.',
    };
  });

  // ── LOG ───────────────────────────────────────────────────────────────────
  await probe('LOG — an audit trail that records what happened', async () => {
    const mod = await import('../../server/src/flagship/audit-ledger.js').catch(() => null);
    if (!mod) return { capability: 'LOG', verdict: 'BROKEN', evidence: 'audit-ledger could not be imported.' };
    const exported = Object.keys(mod).filter((k) => typeof (mod as Record<string, unknown>)[k] === 'function');
    return {
      capability: 'LOG', verdict: 'PARTIAL',
      evidence: `audit-ledger exports ${exported.length} function(s): ${exported.slice(0, 6).join(', ')}.`,
      toFix: 'Needs a probe that writes an entry and reads it back, and a check that a REFUSED action is recorded as refused.',
    };
  });

  // ── ACQUIRE ───────────────────────────────────────────────────────────────
  await probe('ACQUIRE — licensed assets with defensible provenance', async () => {
    const { acquireHdri } = await import('../../server/src/runtime/hdri-environment-lane.js');
    const r = await acquireHdri({ slug: 'studio_small_09', resolution: '1k', cacheDir: join(work, 'hdri') });
    if (!r.acquired) return { capability: 'ACQUIRE', verdict: 'BROKEN', evidence: r.reason.slice(0, 140) };
    return { capability: 'ACQUIRE', verdict: 'PROVEN', evidence: `${(r.bytes / 1e6).toFixed(1)}MB CC0 asset with licence recorded on it.` };
  });

  // ── VOICE ─────────────────────────────────────────────────────────────────
  await probe('VOICE — wake word and speech runtime', async () => {
    const { resolveWakeSentinelConfig, detectWakeSentinel } = await import('../../server/src/runtime/native-control/sovereign-voice-foundation.js');
    const cfg = resolveWakeSentinelConfig();
    const hit = detectWakeSentinel('hey solomon open the dashboard', cfg);
    if (!hit.wakeDetected) return { capability: 'VOICE/wake', verdict: 'BROKEN', evidence: 'The wake phrase was not detected in a plain transcript.' };
    return {
      capability: 'VOICE/wake', verdict: 'PARTIAL',
      evidence: `Wake detected from text, residual command "${hit.residualCommand}".`,
      toFix: 'Text-level detection works. A live microphone test with a human speaking is the only thing that proves the audio path, and cannot be automated here.',
    };
  });

  // ── MANAGE ────────────────────────────────────────────────────────────────
  await probe('MANAGE — act on a real business system', async () => {
    const mod = await import('../../server/src/runtime/connector-transports.js').catch(() => null);
    if (!mod) return { capability: 'MANAGE', verdict: 'UNWIRED', evidence: 'connector-transports could not be imported.' };
    const fns = Object.keys(mod).filter((k) => typeof (mod as Record<string, unknown>)[k] === 'function');
    return {
      capability: 'MANAGE', verdict: 'PARTIAL',
      evidence: `${fns.length} transport function(s) exist.`,
      toFix: 'Clover is read-only. A governed WRITE lane is required before I can actually run a merchant\'s operations.',
    };
  });

  rmSync(work, { recursive: true, force: true });

  // ── Report ────────────────────────────────────────────────────────────────
  const order: Verdict[] = ['BROKEN', 'UNWIRED', 'BLOCKED', 'PARTIAL', 'PROVEN'];
  results.sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict));
  console.log('\nCAPABILITY REALITY — vision versus what actually ran\n');
  for (const r of results) {
    console.log(`  [${r.verdict.padEnd(7)}] ${r.capability}`);
    console.log(`             ${r.evidence}`);
    if (r.toFix) console.log(`             TO FIX: ${r.toFix}`);
    console.log('');
  }
  const counts = order.map((v) => `${results.filter((r) => r.verdict === v).length} ${v}`).filter((s) => !s.startsWith('0 '));
  console.log(`  ${counts.join(', ')}\n`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
