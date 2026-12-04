#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — appforge external adapters, native in Solomon's spine.
// Ports baas_supabase / baas_pocketbase / codegen_openhands / codegen_aider / deploy_coolify. The native
// deterministic parts (Supabase migration SQL with owner-scoped RLS; PocketBase schema) are asserted
// directly; the external calls (PocketBase Admin API, OpenHands, Aider, Coolify) are injectable governed
// seams — honest SKIP (BaaS) / FALLBACK (codegen) when unwired, never a fabricated backend. Hermetic.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const ad = await import('../../server/src/apps/appforge/adapters.js') as any;
  const { runBuild } = await import('../../server/src/apps/appforge/forge-orchestrator.js') as any;
  const { renderSupabaseMigrations, supabaseBaas, pocketbaseCollections, pocketbaseBaas, openhandsCodegen, aiderCodegen, coolifyDeploy } = ad;

  const spec = { name: 'CRM', entities: [{ name: 'Contact', fields: [{ name: 'Full Name', type: 'string', required: true }, { name: 'Email', type: 'email' }, { name: 'Deals', type: 'number' }] }] };

  // ── SUPABASE: real SQL with owner-scoped RLS (the security invariant) ────────
  const sql = renderSupabaseMigrations(spec);
  assert.match(sql, /create table if not exists "contact"/, 'a table per entity, by slug');
  assert.match(sql, /owner_id uuid not null default auth\.uid\(\) references auth\.users/, 'rows are owner-scoped to the signed-in user');
  assert.match(sql, /enable row level security/, 'RLS is enabled');
  assert.match(sql, /using \(owner_id = auth\.uid\(\)\) with check \(owner_id = auth\.uid\(\)\)/, 'the policy scopes reads AND writes to the owner');
  assert.ok(!/using \(true\)/.test(sql), 'NEVER using(true) — no all-rows-to-all-users policy');
  assert.match(sql, /"full_name" text not null/, 'required field → not null, pg type mapped');
  assert.match(sql, /"deals" numeric/, 'number → numeric');

  const bp = await (supabaseBaas().provision(spec, []));
  assert.equal(bp.status, 'provisioned', 'supabase adapter provisions (renders) natively');
  assert.ok(bp.files?.[0]?.path === 'supabase/migrations/0001_init.sql', 'and contributes the migration file to the build');

  // ── POCKETBASE: native schema + external Admin API (injected) ────────────────
  const cols = pocketbaseCollections(spec);
  assert.equal(cols[0].name, 'contact', 'collection per entity');
  assert.deepEqual(cols[0].schema.map((s: any) => [s.name, s.type]), [['full_name', 'text'], ['email', 'email'], ['deals', 'number']], 'pb types mapped');

  let pbSteps: string[] = [];
  const pbSkip = await pocketbaseBaas().provision(spec, pbSteps); // no http → not configured
  assert.ok(pbSkip.status === 'skipped' && pbSteps.some((s) => /not configured/.test(s)), 'no transport → honest skip, no fake backend');

  pbSteps = [];
  const okHttp = async (req: any) => {
    if (req.url.includes('auth-with-password')) return { status: 200, json: { token: 'tok123' } };
    if (req.url.endsWith('/api/collections')) return { status: 200, json: {} };
    if (req.url.includes('/health')) return { status: 200, json: {} };
    if (req.url.includes('/api/v1/version')) return { status: 200, json: { version: '4' } };
    return { status: 404 };
  };
  const pbOk = await pocketbaseBaas({ baseUrl: 'http://pb.local', adminEmail: 'a@b.c', adminPassword: 'x', http: okHttp }).provision(spec, pbSteps);
  assert.ok(pbOk.status === 'provisioned' && pbSteps.some((s) => /provisioned 1\/1 collection/.test(s)), 'wired transport → collections created, honest count');

  pbSteps = [];
  const pbAuthFail = await pocketbaseBaas({ baseUrl: 'http://pb.local', adminEmail: 'a@b.c', http: async () => ({ status: 401 }) }).provision(spec, pbSteps);
  assert.ok(pbAuthFail.status === 'skipped' && pbSteps.some((s) => /admin auth failed/.test(s)), 'auth failure → skip + fallback note');

  // ── OPENHANDS: reachability check that always falls back to built-in ─────────
  let oSteps: string[] = [];
  assert.equal(await openhandsCodegen().generate(spec, 'p', oSteps), null, 'no URL → fallback');
  assert.ok(oSteps.some((s) => /OPENHANDS_URL not set/.test(s)), 'and says why');
  oSteps = [];
  assert.equal(await openhandsCodegen({ url: 'http://oh.local', http: okHttp }).generate(spec, 'p', oSteps), null, 'reachable but full build not enabled → fallback');
  assert.ok(oSteps.some((s) => /full agent build not yet enabled/.test(s)), 'never claims a build it did not produce');

  // ── AIDER: driven via injected run seam; rejects partial/failed ──────────────
  let aSteps: string[] = [];
  assert.equal(await aiderCodegen().generate(spec, 'p', aSteps), null, 'no CLI → fallback');
  aSteps = [];
  const good = await aiderCodegen({ run: async () => ({ code: 0, files: [{ path: 'index.html', contents: '<html></html>' }] }) }).generate(spec, 'p', aSteps);
  assert.ok(good && good[0].path === 'index.html' && aSteps.some((s) => /Aider generated/.test(s)), 'a clean run yields its files');
  aSteps = [];
  assert.equal(await aiderCodegen({ run: async () => ({ code: 1, files: [] }) }).generate(spec, 'p', aSteps), null, 'nonzero exit → reject partial, fallback');
  aSteps = [];
  assert.equal(await aiderCodegen({ run: async () => ({ code: 0, files: [{ path: 'notes.txt', contents: 'x' }] }) }).generate(spec, 'p', aSteps), null, 'no index.html → fallback (no incomplete paid artifact)');
  aSteps = [];
  assert.equal(await aiderCodegen({ run: async () => { throw new Error('boom'); } }).generate(spec, 'p', aSteps), null, 'a thrown run → fallback, not a crash');

  // ── COOLIFY: reachability, no fabricated public URL ──────────────────────────
  let dSteps: string[] = [];
  assert.equal(await coolifyDeploy().deploy([], 'App', dSteps), null, 'not configured → no URL');
  dSteps = [];
  assert.equal(await coolifyDeploy({ url: 'http://cool.local', token: 't', http: okHttp }).deploy([], 'App', dSteps), null, 'reachable but full deploy needs a git source → no URL claimed');
  assert.ok(dSteps.some((s) => /connect a git source/.test(s)), 'honest next-step, not a fake URL');

  // ── INTEGRATION through the orchestrator ─────────────────────────────────────
  const downGen = async () => ({ ok: false, value: null, model: 'none', latencyMs: 1, providerLane: 'LOCAL_PROVIDER_UNAVAILABLE' });
  const r = await runBuild({
    prompt: 'a CRM with contacts', plan: downGen,
    baas: supabaseBaas(),
    codegenAgent: openhandsCodegen({ url: 'http://oh.local', http: okHttp }), // reachable → falls back to builtin
    deploy: coolifyDeploy(),
  });
  assert.equal(r.codegenEngine, 'builtin', 'OpenHands fell back to the built-in generator');
  assert.ok(r.files.some((f: any) => f.path === 'supabase/migrations/0001_init.sql'), 'the Supabase migration is bundled into the build output');
  assert.ok(Buffer.from(r.zip).includes(Buffer.from('supabase/migrations/0001_init.sql')), 'and it ships inside the .zip');
  assert.equal(r.publicUrl, null, 'no deploy URL is fabricated');
  assert.ok(r.steps.some((s: string) => /Supabase: rendered/.test(s)) && r.steps.some((s: string) => /full agent build not yet enabled/.test(s)), 'every stage reported honestly');

  // aider path: a clean agent run is used instead of the built-in.
  const r2 = await runBuild({
    prompt: 'a CRM', plan: downGen, baas: supabaseBaas(),
    codegenAgent: aiderCodegen({ run: async () => ({ code: 0, files: [{ path: 'index.html', contents: '<html>agent</html>' }] }) }),
  });
  assert.equal(r2.codegenEngine, 'aider', 'a clean Aider run is credited');
  assert.ok(r2.files.some((f: any) => f.path === 'index.html') && r2.files.some((f: any) => f.path === 'supabase/migrations/0001_init.sql'), 'agent files + the bundled migration both present');

  console.log('APPFORGE_EXTERNAL_ADAPTERS PASS · native Supabase migration (owner-scoped RLS) + PocketBase schema; OpenHands/Aider/Coolify as governed seams — honest skip/fallback, no fabricated backend or deploy; integrated through the orchestrator (migration bundled into the .zip)');
}

main().catch((error) => { console.error(error); process.exit(1); });
