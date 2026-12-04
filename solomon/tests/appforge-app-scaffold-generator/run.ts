#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — Stage 2 proof (app-spec → generated app), native in
// Solomon's spine. Chains onto Stage 1: planAppSpec(prompt).spec → renderAppFiles(spec). Deterministic +
// hermetic (no model, no network). Hard-asserts the two ported invariants: the AUTH HONESTY GATE and
// XSS-safe injection of an ADVERSARIAL, prompt-derived spec.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  const planner = await import('../../server/src/apps/appforge/app-spec-planner.js');
  const gen = await import('../../server/src/apps/appforge/app-scaffold-generator.js');
  const { planAppSpec } = planner as any;
  const { renderAppFiles, generateAppTo, escapeSpecForScript, applyAuthHonestyGate } = gen as any;

  // 1. CHAIN — Stage 1 (heuristic lane) feeds Stage 2; three real files come out.
  const downGen = async () => ({ ok: false, value: null, model: 'none', latencyMs: 1, providerLane: 'LOCAL_PROVIDER_UNAVAILABLE' });
  const planned = await planAppSpec({ prompt: 'a task tracker with tasks and projects', generate: downGen });
  const files = renderAppFiles(planned.spec);
  const byName = Object.fromEntries(files.map((f: any) => [f.path, f.contents]));
  assert.deepEqual(files.map((f: any) => f.path).sort(), ['README.md', 'app-spec.json', 'index.html'], 'three artifacts generated');

  // 2. AUTH HONESTY GATE — the app-spec written out never claims an auth boundary the app doesn't enforce.
  const writtenSpec = JSON.parse(byName['app-spec.json']);
  assert.equal(writtenSpec.auth.enabled, false, 'generated app-spec marks auth disabled (not implemented)');
  assert.equal(writtenSpec.auth.implemented, false, 'auth is explicitly not implemented');
  assert.equal(writtenSpec.auth.requested, true, 'the requested intent is preserved (heuristic spec asked for auth)');
  assert.match(writtenSpec.auth.note, /not implemented/i, 'a human-readable honesty note is present');
  // The gate is idempotent and pure at the function level too.
  const gated = applyAuthHonestyGate({ name: 'X', entities: [], auth: { enabled: true, roles: ['admin'] } });
  assert.deepEqual([gated.auth.enabled, gated.auth.implemented, gated.auth.requested, gated.auth.roles], [false, false, true, ['admin']], 'gate downgrades enabled, keeps requested + roles');

  // 3. RUNNABLE SHAPE — the index.html carries the app, schema-driven, localStorage-persisted.
  const html = byName['index.html'];
  assert.match(html, /<title>/, 'index.html is a real HTML doc');
  assert.match(html, /localStorage/, 'the generated app persists to localStorage');
  assert.ok(html.includes('Task') || html.includes('Project'), 'the entities from the spec appear in the app');

  // 4. INJECTION SAFETY (the security invariant) — an ADVERSARIAL spec cannot break out of the <script>
  //    or the markup. The dangerous literal must NOT survive; only its escaped forms may.
  const evil = renderAppFiles({
    name: 'PWNMARK</script><img src=x onerror=alert(1)>',
    entities: [{ name: 'Note</script>', fields: [{ name: '<b>evilfield', type: 'string' }] }],
  });
  const evilHtml = evil.find((f: any) => f.path === 'index.html')!.contents;
  assert.ok(!evilHtml.includes('PWNMARK</script>'), 'the raw </script> breakout from the app NAME is neutralized');
  assert.ok(!evilHtml.includes('Note</script>'), 'the raw </script> breakout from an ENTITY name is neutralized');
  assert.ok(!evilHtml.includes('<img src=x onerror=alert(1)>'), 'the injected <img> tag never reaches the markup');
  assert.ok(!evilHtml.includes('<b>evilfield'), 'a field name with markup is not emitted as live markup');
  // …and the escaped forms ARE present, proving the content is preserved, just neutralized.
  assert.ok(evilHtml.includes('PWNMARK&lt;/script&gt;'), 'the app name is HTML-escaped in title/header');
  assert.ok(evilHtml.includes('\\u003c/script\\u003e'), 'the spec JSON is \\u-escaped for the <script> context');
  // The escaper itself is exact.
  assert.equal(escapeSpecForScript('{"a":"<x>&y"}'), '{"a":"\\u003cx\\u003e\\u0026y"}', 'escapeSpecForScript maps < > & → \\u00xx');

  // 5. README carries the brief + entities.
  assert.match(byName['README.md'], /Ronin App Forge/);
  assert.ok(byName['README.md'].includes('Task') || byName['README.md'].includes('Project'), 'README lists the entities');

  // 6. DISK PERSISTENCE — generateAppTo writes the set to a directory (mirrors generate_app).
  const dir = mkdtempSync(join(tmpdir(), 'appforge-gen-'));
  try {
    const written = generateAppTo(planned.spec, dir);
    assert.deepEqual(written.sort(), ['README.md', 'app-spec.json', 'index.html'], 'generateAppTo returns the filenames');
    for (const name of written) assert.ok(existsSync(join(dir, name)) && readFileSync(join(dir, name), 'utf8').length > 0, `${name} written non-empty`);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 7. DETERMINISTIC — same spec → byte-identical output (hermetic, no clock/randomness in the render).
  assert.equal(renderAppFiles(planned.spec).map((f: any) => f.contents).join('\u0000'),
               renderAppFiles(planned.spec).map((f: any) => f.contents).join('\u0000'), 'generation is deterministic');

  console.log('APPFORGE_APP_SCAFFOLD_GENERATOR PASS · appforge Stage 2 runs native in Solomon; app-spec → runnable CRUD app, auth honesty gate enforced, adversarial spec injection neutralized, deterministic; chains onto Stage 1');
}

main().catch((error) => { console.error(error); process.exit(1); });
