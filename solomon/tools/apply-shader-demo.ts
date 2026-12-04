#!/usr/bin/env tsx
// Demo the compositing lane: layer a stack of vetted shader effects over a Titan-constructed frame via
// vgpu/node, tier-gated. Usage: tools/apply-shader-demo.ts [basePng] [quality]
import { initDb } from '../server/src/storage/db.js';
import { seedBaseShaderAssets } from '../server/src/runtime/shader-asset-seed.js';
import { applyShaderStack } from '../server/src/runtime/vgpu-shader-render.js';
import type { ShaderQuality } from '../server/src/runtime/vgpu-shader-tier.js';
import { join } from 'node:path';

async function main(): Promise<void> {
  initDb();
  seedBaseShaderAssets();
  const base = process.argv[2] ?? join(process.cwd(), 'data', 'evidence-screenshots', 'titan-9e303b892ff13746.png');
  const quality = (process.argv[3] ?? 'standard') as ShaderQuality;
  const out = base.replace(/\.png$/, `-graded.png`);
  const stack = ['fx-grade-teal-orange', 'fx-vignette', 'fx-glow', 'fx-film-grain'];
  console.log(`base: ${base.split('/').pop()} · quality: ${quality} · stack: ${stack.join(' → ')}`);
  const t0 = Date.now();
  const r = await applyShaderStack(base, stack, { quality }, out);
  console.log(`tier: ${r.tier} · ok: ${r.ok} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`applied: ${r.applied.join(', ') || '(none)'}`);
  console.log(`skipped: ${r.skipped.map((s) => `${s.id} — ${s.reason}`).join(' | ') || 'none'}`);
  if (r.reason) console.log(`reason: ${r.reason}`);
  if (r.ok) console.log(`→ ${r.outputPath}`); else process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
