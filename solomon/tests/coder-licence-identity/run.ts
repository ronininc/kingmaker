#!/usr/bin/env tsx
// CODER LICENCE IDENTITY — the non-commercial coder denylist is enforced against the WEIGHTS, not
// the tag. A fake Ollama HTTP server (loopback, ephemeral port) serves /api/tags + /api/show for:
//   qwen2.5-coder:3b   the denied model itself (digest AAA)
//   mycoder:latest     `ollama cp qwen2.5-coder:3b mycoder` → same digest AAA
//   qwen2.5-coder:7b   an alias planted under a PREFERRED coder name → same digest AAA
//   fromcoder:latest   Modelfile FROM qwen2.5-coder:3b → details.parent_model
//   orphan:latest      copied, then the denied tag removed → only the GGUF licence says qwen-research
//   goodcoder:latest   a genuinely different model (Apache-2.0 Qwen2.5-Coder 1.5B)
//   qwen2.5-coder:1.5b the legitimate 8 GB coder
//   broken:latest      /api/show answers HTTP 500
// and proves: alias/parent/licence → DENIED; different model → ALLOWED; the documented fail-safe
// (nothing listening / not installed → UNSERVABLE, reachable-but-unknowable → UNVERIFIABLE → refused);
// the external-coder runner refuses the alias before the tool is ever spawned; the readiness codegen
// pick skips an alias hiding under a preferred name. Hermetic: loopback fake only, no real model.
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed += 1;
  console.log(`  ok ${passed} - ${name}`);
}

const AAA = 'a'.repeat(64);
const TAGS = [
  { name: 'qwen2.5-coder:3b', digest: AAA, size: 1_900_000_000 },
  { name: 'mycoder:latest', digest: AAA, size: 1_900_000_000 },
  { name: 'qwen2.5-coder:7b', digest: AAA, size: 1_900_000_000 },
  { name: 'fromcoder:latest', digest: 'c'.repeat(64), size: 1_900_000_000 },
  { name: 'orphan:latest', digest: 'd'.repeat(64), size: 1_900_000_000 },
  { name: 'goodcoder:latest', digest: 'b'.repeat(64), size: 986_000_000 },
  { name: 'qwen2.5-coder:1.5b', digest: 'e'.repeat(64), size: 986_000_000 },
  { name: 'broken:latest', digest: 'f'.repeat(64), size: 986_000_000 },
];
const QWEN_RESEARCH = { 'general.basename': 'Qwen2.5-Coder', 'general.size_label': '3B', 'general.license': 'other', 'general.license.name': 'qwen-research' };
const APACHE_15B = { 'general.basename': 'Qwen2.5-Coder', 'general.size_label': '1.5B', 'general.license': 'apache-2.0' };
const SHOW: Record<string, any> = {
  'qwen2.5-coder:3b': { license: 'Qwen RESEARCH LICENSE AGREEMENT ...', details: { parent_model: '', family: 'qwen2' }, model_info: QWEN_RESEARCH },
  'mycoder:latest': { license: 'Qwen RESEARCH LICENSE AGREEMENT ...', details: { parent_model: '', family: 'qwen2' }, model_info: QWEN_RESEARCH },
  'qwen2.5-coder:7b': { license: 'Qwen RESEARCH LICENSE AGREEMENT ...', details: { parent_model: '', family: 'qwen2' }, model_info: QWEN_RESEARCH },
  // A Modelfile FROM build whose metadata was otherwise scrubbed: only the parent names the weights.
  'fromcoder:latest': { license: '', details: { parent_model: 'qwen2.5-coder:3b', family: 'qwen2' }, model_info: {} },
  // The denied tag is gone; the GGUF licence field is what remains.
  'orphan:latest': { license: '', details: { parent_model: '', family: 'qwen2' }, model_info: { 'general.license.name': 'qwen-research' } },
  'goodcoder:latest': { license: 'Apache License Version 2.0', details: { parent_model: '', family: 'qwen2' }, model_info: APACHE_15B },
  'qwen2.5-coder:1.5b': { license: 'Apache License Version 2.0', details: { parent_model: '', family: 'qwen2' }, model_info: APACHE_15B },
};

function tagOf(name: string): string { return name.includes(':') ? name : `${name}:latest`; }

async function main(): Promise<void> {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      requests.push(`${req.method} ${req.url}`);
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') { res.end(JSON.stringify({ models: TAGS })); return; }
      if (req.url === '/api/show') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const name = tagOf(String(body.model ?? body.name ?? ''));
        if (name === 'broken:latest') { res.statusCode = 500; res.end('{"error":"boom"}'); return; }
        const s = SHOW[name];
        if (!s) { res.statusCode = 404; res.end(`{"error":"model '${name}' not found"}`); return; }
        res.end(JSON.stringify(s)); return;
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // A port with nothing listening (bind, read the port, close).
  const deadPort = await new Promise<number>((r) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });

  const idm = await import('../../server/src/runtime/model-licence-identity.js');
  const orch = await import('../../server/src/runtime/sovereign-ollama-orchestrator.js');
  const ext = await import('../../server/src/runtime/coding/external-coding-agent.js');
  const verify = (m: string, u = baseUrl) => idm.verifyModelLicenceIdentity(m, u, { isDeniedName: orch.isNonCommercialModel, noCache: true, timeoutMs: 2_000 });

  const root = mkdtempSync(join(tmpdir(), 'solomon-licence-id-'));
  try {
    await check('premise: the NAME rule alone lets the alias through (this is the defect)', () => {
      assert.equal(orch.isNonCommercialModel('mycoder'), false);
      assert.equal(orch.isNonCommercialModel('qwen2.5-coder:3b'), true);
    });
    await check('alias via `ollama cp` (same manifest digest as the denied tag) → DENIED digest-alias', async () => {
      const v = await verify('mycoder');
      assert.equal(v.verdict, 'DENIED'); assert.equal(v.basis, 'digest-alias'); assert.match(v.reason, /alias of the non-commercial qwen2\.5-coder:3b/);
      assert.equal(idm.licenceVerdictAllowsUse(v), false);
    });
    await check('Modelfile FROM the denied model → DENIED parent-model', async () => {
      const v = await verify('fromcoder:latest');
      assert.equal(v.verdict, 'DENIED'); assert.equal(v.basis, 'parent-model');
    });
    await check('copy whose denied source tag was removed → DENIED by the GGUF licence (qwen-research)', async () => {
      const v = await verify('orphan');
      assert.equal(v.verdict, 'DENIED'); assert.equal(v.basis, 'gguf-licence');
    });
    await check('a genuinely different model → ALLOWED (no false deny)', async () => {
      for (const m of ['goodcoder', 'qwen2.5-coder:1.5b']) {
        const v = await verify(m);
        assert.equal(v.verdict, 'ALLOWED', `${m}: ${v.reason}`); assert.equal(idm.licenceVerdictAllowsUse(v), true);
      }
    });
    await check('fail-safe: reachable Ollama that cannot identify the model → UNVERIFIABLE → not usable', async () => {
      const v = await verify('broken');
      assert.equal(v.verdict, 'UNVERIFIABLE'); assert.equal(idm.licenceVerdictAllowsUse(v), false);
    });
    await check('fail-safe: nothing listening, or tag not installed → UNSERVABLE (no weights can be served) → usable', async () => {
      const dead = await verify('mycoder', `http://127.0.0.1:${deadPort}`);
      assert.equal(dead.verdict, 'UNSERVABLE'); assert.equal(dead.basis, 'unreachable');
      const missing = await verify('not-here:latest');
      assert.equal(missing.verdict, 'UNSERVABLE'); assert.equal(missing.basis, 'not-installed');
    });
    await check('a definitive verdict is cached per base URL + tag + digest (one /api/tags on a repeat, no /api/show)', async () => {
      idm.__resetModelLicenceIdentityCache();
      await idm.verifyModelLicenceIdentity('goodcoder', baseUrl, { isDeniedName: orch.isNonCommercialModel });
      const before = requests.length;
      const v = await idm.verifyModelLicenceIdentity('goodcoder', baseUrl, { isDeniedName: orch.isNonCommercialModel });
      assert.equal(v.verdict, 'ALLOWED');
      assert.deepEqual(requests.slice(before), ['GET /api/tags']);
    });

    // ── The external-coder runner: refused before the tool is spawned ──────────
    const bin = join(root, 'aider');
    const spawned = join(root, 'spawned');
    writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('aider 0.86.1'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(spawned)}, 'yes');
const mf = argv.indexOf('--message-file');
for (const f of mf >= 0 ? argv.slice(mf + 2) : []) fs.writeFileSync(f, '// edited\\n');
process.exit(0);
`);
    chmodSync(bin, 0o755);
    const env = (model: string): NodeJS.ProcessEnv => ({
      PATH: String(process.env.PATH ?? ''), HOME: root, SOLOMON_AIDER_BIN: bin,
      SOLOMON_EXTERNAL_CODER_MODEL: model, SOLOMON_LOCAL_CODING_MODEL_URL: baseUrl,
    });
    const runDeps = { audit: () => {}, slot: async <T>(_o: string, t: () => Promise<T>) => t(), killGraceMs: 100, commonDirs: [] };
    const work = (): string => { const d = mkdtempSync(join(root, 'w-')); mkdirSync(d, { recursive: true }); return d; };
    await check('runner: SOLOMON_EXTERNAL_CODER_MODEL=mycoder (alias of the denied weights) → refused NON_COMMERCIAL_MODEL, tool never spawned', async () => {
      rmSync(spawned, { force: true });
      const r = await ext.runExternalCodingAgent({ tool: 'aider', cwd: work(), prompt: 'x', files: ['a.js'], actor: 'test', env: env('mycoder') }, runDeps);
      assert.equal(r.ok, false); assert.equal(r.refused, 'NON_COMMERCIAL_MODEL'); assert.match(r.reason, /digest-alias/);
      assert.equal(existsSync(spawned), false, 'the tool must not run on denied weights');
    });
    await check('runner: an unidentifiable model on a reachable Ollama → refused MODEL_IDENTITY_UNVERIFIED', async () => {
      rmSync(spawned, { force: true });
      const r = await ext.runExternalCodingAgent({ tool: 'aider', cwd: work(), prompt: 'x', files: ['a.js'], actor: 'test', env: env('broken') }, runDeps);
      assert.equal(r.refused, 'MODEL_IDENTITY_UNVERIFIED'); assert.equal(existsSync(spawned), false);
    });
    await check('runner: a genuinely different model is allowed and runs', async () => {
      rmSync(spawned, { force: true });
      const r = await ext.runExternalCodingAgent({ tool: 'aider', cwd: work(), prompt: 'x', files: ['a.js'], actor: 'test', env: env('goodcoder') }, runDeps);
      assert.equal(r.refused, null, r.reason); assert.equal(r.ok, true, r.reason); assert.equal(existsSync(spawned), true);
    });

    // ── The readiness codegen pick ─────────────────────────────────────────────
    await check('readiness pick: an alias planted under a PREFERRED coder name (qwen2.5-coder:7b) is skipped for the clean model', async () => {
      const installed = ['qwen2.5-coder:7b', 'qwen2.5-coder:1.5b'];
      const sizes = { 'qwen2.5-coder:7b': 1_900_000_000, 'qwen2.5-coder:1.5b': 986_000_000 };
      assert.equal(orch.selectOllamaModel('codegen', installed, 64, sizes), 'qwen2.5-coder:7b', 'premise: the name-only pick takes the alias');
      idm.__resetModelLicenceIdentityCache();
      assert.equal(await orch.selectLicenceCleanCodegenModel(installed, baseUrl, 64, sizes), 'qwen2.5-coder:1.5b');
    });
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`CODER_LICENCE_IDENTITY PASS · ${passed} checks`);
}

main().catch((error) => {
  console.error('CODER_LICENCE_IDENTITY FAIL', error);
  process.exit(1);
});
