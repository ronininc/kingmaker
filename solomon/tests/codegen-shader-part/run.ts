#!/usr/bin/env tsx
// CODEGEN ↔ SHADER CROSS-STORE PROOF — the vgpu shader lane is available to CodeGen's construction-first
// lane as a vetted code-asset, and a build's shader-finish resolves by JOINING two libraries: the CODE
// adapter (how to run effects) + a validated effect stack from the SHADER store (which effects). Proves
// the join, the emitted glue, and that it FAILS CLOSED on any effect id that isn't really in the library.

import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'codegen-shader-'));
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../');

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/code-asset-store.js');
  const bridge = await import('../../server/src/runtime/codegen-shader-part.js');

  // ── 1. READINESS: seeding both stores exposes the shader-finish capability to CodeGen ──────────────
  const ready = bridge.ensureShaderConstructionReady();
  check('READY-01', ready.ready === true && ready.codeAsset === true && ready.effectCount >= 1, `both stores seeded → shader-finish capability is available (codeAsset=${ready.codeAsset}, effects=${ready.effectCount})`);

  // ── 2. The vgpu lane is a first-class code-asset, discoverable BY CAPABILITY, pointing at real code ─
  const found = store.findCodeAssets({ capability: bridge.SHADER_POST_CAPABILITY });
  const adapter = found[0];
  check('ASSET-01', found.length === 1 && adapter.category === 'adapter' && adapter.id === bridge.VGPU_SHADER_CODE_ASSET_ID && store.PERMISSIVE_LICENSE.test(adapter.license), 'CodeGen pulls "image-shader-post" → the vgpu adapter, one permissively-licensed part');
  check('ASSET-02', !!adapter.sourcePath && existsSync(join(REPO_ROOT, adapter.sourcePath)) && /applyShaderStack/.test(adapter.provides), 'the adapter points at a REAL vetted source file (not a dangling path) and advertises applyShaderStack');

  // ── 3. RESOLVE: join the adapter (how) with a validated effect stack (which) → runnable glue ───────
  const stack = ['fx-color-correct', 'fx-tonemap-aces', 'fx-vignette'];
  const resolved = bridge.resolveShaderFinishPart(stack, { quality: 'standard' });
  check('RESOLVE-01', resolved.ok === true && resolved.part?.id === bridge.VGPU_SHADER_CODE_ASSET_ID && resolved.effects?.length === 3, 'a cinematic-finish build resolves to the adapter + 3 validated effects');
  const modes = (resolved.effects ?? []).map((e) => e.mode).join(',');
  check('RESOLVE-02', modes === 'post,post,overlay', `each effect carries its real mode from the shader store (${modes}) — post effects sample the frame, overlay blends`);
  check('GLUE-01', !!resolved.glue && /applyShaderStack\(basePngPath/.test(resolved.glue) && stack.every((id) => resolved.glue!.includes(id)), 'the emitted glue calls applyShaderStack with exactly the requested, real effect ids (the model writes only this)');

  // ── 4. FAIL-CLOSED: the join refuses to compose glue that names a phantom effect, or an empty stack ─
  const phantom = bridge.resolveShaderFinishPart(['fx-color-correct', 'fx-does-not-exist']);
  check('FAILCLOSED-01', phantom.ok === false && /fx-does-not-exist/.test(phantom.reason ?? '') && /phantom/.test(phantom.reason ?? ''), 'an effect id absent from the shader store ABORTS the resolve — no phantom effect can reach generated code');
  const empty = bridge.resolveShaderFinishPart([]);
  check('FAILCLOSED-02', empty.ok === false && /at least one/.test(empty.reason ?? ''), 'an empty effect stack is refused (a finish needs at least one real effect)');

  console.log(`\nCODEGEN ↔ SHADER CROSS-STORE: ${n}/${n} passed — vgpu shader lane housed as a code-asset; a shader-finish build JOINS the code + effect libraries into vetted glue, fail-closed on any phantom effect.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
