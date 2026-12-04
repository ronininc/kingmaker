import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The side-by-side render depends on the server KEEPING the captured original as
// `_original.html` in the project — servable via the same preview API the rebuild
// uses, listed in filePaths (so the client can detect it), and absent from an
// ordinary build. Network-free: the original HTML is passed in directly.
const RT = mkdtempSync(join(tmpdir(), 'sbs-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');

async function main() {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { runGovernedCodeGeneration, resolveGovernedCodegenPreviewFile } = await import('../../server/src/runtime/codegen-core.js');
  const { groundRecreationFromTranscript } = await import('../../server/src/runtime/recreate-site.js');
  initDb(); createTenant('primary', 'P');

  // ── GROUNDING IS NOT EAGER (adversarial #5): a URL alone never triggers a fetch —
  // only an explicit rebuild intent does. These return before any egress.
  assert.equal(await groundRecreationFromTranscript('add a link to https://example.com'), null, 'a URL without rebuild intent does not ground (no fetch)');
  assert.equal(await groundRecreationFromTranscript('rebuild our homepage'), null, 'rebuild intent without a URL does not ground');
  assert.equal(await groundRecreationFromTranscript('just some notes'), null, 'no URL, no intent');

  const original = '<!doctype html><html><head><title>Ridgeline</title></head><body><h1>ORIGINAL SITE</h1></body></html>';
  const res = await runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'op',
    prompt: 'a premium portfolio site for a design studio',
    promptOrigin: 'typed', surfaceOrigin: 'codegen',
    originalSourceHtml: original,
    originalSourceUrl: 'https://ridgeline.example',
  } as never) as { project?: { projectId: string; filePaths: string[] } };

  const project = res.project!;
  assert.ok(project?.projectId, 'a project was produced');
  assert.ok(project.filePaths.includes('_original.html'), 'the captured original is listed in filePaths (client detects it here)');

  const served = readFileSync(resolveGovernedCodegenPreviewFile({
    tenantId: 'primary', userId: 'op', projectId: project.projectId, requestedPath: '_original.html',
  }), 'utf8');
  assert.match(served, /ORIGINAL SITE/, 'the served original is the real captured markup');
  assert.match(served, /<base href="https:\/\/ridgeline\.example">/, 'a <base> is injected so its relative assets resolve');
  // The recreation itself still renders (the rebuild pane).
  const rebuild = readFileSync(resolveGovernedCodegenPreviewFile({
    tenantId: 'primary', userId: 'op', projectId: project.projectId, requestedPath: 'index.html',
  }), 'utf8');
  assert.match(rebuild, /id="hero-title"/, 'the rebuild is the premium template');

  // A plain build (no source) must NOT carry an _original.html — no silent extra file.
  const plain = await runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'op', prompt: 'a premium portfolio site for a bakery',
    promptOrigin: 'typed', surfaceOrigin: 'codegen',
  } as never) as { project?: { filePaths: string[] } };
  assert.ok(!plain.project!.filePaths.includes('_original.html'), 'a plain build has no _original.html');

  // A grounded rebuild is FORCED to static_site even when the (URL-stripped) prompt
  // reads like a CLI — otherwise the feature would silently not fire (adversarial #3).
  const bareUrlRebuild = await runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'op',
    prompt: 'rebuild', // the URL-stripped remnant of "rebuild https://acme.com"
    promptOrigin: 'typed', surfaceOrigin: 'codegen',
    groundingSpec: { provenance: {}, unmet: [], brandName: 'Acme' },
    originalSourceHtml: '<html><head></head><body>ACME</body></html>',
    originalSourceUrl: 'https://acme.com',
  } as never) as { project?: { projectType: string; filePaths: string[] } };
  assert.equal(bareUrlRebuild.project!.projectType, 'static_site', 'a grounded rebuild is a static site regardless of the leftover prompt');
  assert.ok(bareUrlRebuild.project!.filePaths.includes('_original.html'), 'and it still persists the original');

  console.log('side-by-side render: all checks PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
