import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'solomon-voice-cloudflare-loop-'));
  const dataRoot = join(root, 'data');
  const wrangler = join(root, 'wrangler');
  const commandLog = join(root, 'wrangler-commands.jsonl');
  const projectState = join(root, 'project-created');
  process.env.SOLOMON_DATA_DIR = dataRoot;
  process.env.SOLOMON_RUNTIME_ROOT = root;
  process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
  process.env.SOLOMON_ENV_PATH = join(root, '.env');
  process.env.SOLOMON_WRANGLER_PATH = wrangler;
  process.env.SOLOMON_RUNTIME_MODE = 'development';
  process.env.SOLOMON_LOCAL_OWNER_MODE = '1';
  process.env.SOLOMON_REQUIRE_AUTH = '0';
  process.env.SOLOMON_REQUIRE_ONLINE_READINESS = '0';
  // This proves orchestration, validation, deployment, revision identity and
  // evidence—not the speed of whichever local coding model is installed on the
  // developer machine. Force the bounded fallback so the test cannot look hung
  // or change meaning with the host's Ollama inventory.
  process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '100';

  writeFileSync(wrangler, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(commandLog)}, JSON.stringify(args) + '\\n');
if (args.join(' ') === 'pages project list --json') {
  const exists = fs.existsSync(${JSON.stringify(projectState)});
  const name = exists ? fs.readFileSync(${JSON.stringify(projectState)}, 'utf8') : '';
  process.stdout.write(JSON.stringify(exists ? [{'Project Name':name,'Project Domains':name + '.pages.dev','Git Provider':'','Last Modified':'now'}] : []));
} else if (args[0] === 'pages' && args[1] === 'project' && args[2] === 'create') {
  fs.writeFileSync(${JSON.stringify(projectState)}, args[3]);
  process.stdout.write('Project created\\n');
} else if (args[0] === 'pages' && args[1] === 'deploy') {
  const stage = args[2];
  if (!fs.existsSync(require('node:path').join(stage, 'index.html'))) process.exit(31);
  const forbidden = ['.env','solomon-codegen-proof.json','package.json','README.md'];
  if (forbidden.some((name) => fs.existsSync(require('node:path').join(stage, name)))) process.exit(32);
  process.stdout.write('Deployment complete: https://voice-loop-site.pages.dev\\n');
} else process.exit(33);
`);
  chmodSync(wrangler, 0o755);

  try {
    const [{ initDb }, { createTenant }, { planRoute }, { currentWall }] = await Promise.all([
      import('../../server/src/storage/db.js'),
      import('../../server/src/storage/tenants.js'),
      import('../../server/src/runtime/route-dispatch.js'),
      import('../../server/src/runtime/evidence-feed.js'),
    ]);
    initDb();
    createTenant('primary', 'Primary Voice Cloudflare Tenant');

    const create = await planRoute('codegen', {
      tenantId: 'primary', userId: 'operator', conversationId: 'voice-cloudflare-loop',
      transcript: 'Build and deploy a responsive static website called Voice Loop Site to Cloudflare with a bold hero, services, and contact section.',
    });
    assert.equal(create.kind, 'READY');
    if (create.kind !== 'READY') throw new Error('CodeGen create plan was not ready.');
    const created = await create.execute();
    assert.equal(created.executed, true);
    assert.ok(created.artifactId, 'voice create must return the live artifact identity');
    assert.match(created.spoken, /live at https:\/\/voice-loop-site\.pages\.dev/i);

    const revise = await planRoute('codegen', {
      tenantId: 'primary', userId: 'operator', conversationId: 'voice-cloudflare-loop', activeArtifactId: created.artifactId ?? undefined,
      transcript: 'Interrupt the prior website direction, change the accent color to amber, add a case studies section without inventing claims, and deploy this website to Cloudflare.',
    });
    assert.equal(revise.kind, 'READY');
    if (revise.kind !== 'READY') throw new Error('CodeGen revision plan was not ready.');
    const revised = await revise.execute();
    assert.equal(revised.executed, true);
    assert.equal(revised.artifactId, created.artifactId, 'barge-in revision must modify the displayed site rather than creating a sibling');
    assert.match(revised.spoken, /live at https:\/\/voice-loop-site\.pages\.dev/i);

    const calls = readFileSync(commandLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
    assert(calls.some((args) => args.join(' ') === 'pages project list --json'), 'readiness must verify the operator-owned Cloudflare profile');
    assert.equal(calls.filter((args) => args.slice(0, 3).join(' ') === 'pages project create').length, 1, 'existing Pages project must not be recreated during revision');
    assert.equal(calls.filter((args) => args.slice(0, 2).join(' ') === 'pages deploy').length, 2, 'create and revision must each deploy their validated artifact');
    assert(calls.filter((args) => args[0] === 'pages' && args[1] === 'deploy').every((args) => args.includes('--commit-hash')), 'every deployment must be pinned to its validated content hash');

    const panes = currentWall('voice-cloudflare-loop').filter((pane) => pane.title.includes('Cloudflare deployment'));
    assert.equal(panes.length, 2, 'each deployment must become a live task-shaped evidence feed');
    assert(panes.every((pane) => pane.status === 'DONE' && pane.frames.some((frame) => /Uploading/.test(frame.text)) && pane.frames.some((frame) => /Verifying the live endpoint/.test(frame.text))), 'the evidence feed must show upload and endpoint verification, not only a completion card');
    console.log('VOICE_CLOUDFLARE_WEBSITE_LOOP_PASS · spoken create → validated site → live deployment feed → barge-in revision of the same artifact → redeploy');
  } catch (error) {
    const projects = join(dataRoot, 'codegen-projects', 'primary');
    if (existsSync(projects)) {
      for (const entry of readdirSync(projects, { recursive: true, encoding: 'utf8' })) {
        if (!String(entry).endsWith('solomon-codegen-proof.json')) continue;
        const proof = JSON.parse(readFileSync(join(projects, String(entry)), 'utf8')) as { outputTruth?: string; validationPerformed?: string[] };
        console.error('Cloudflare loop artifact proof:', { outputTruth: proof.outputTruth, validationPerformed: proof.validationPerformed });
      }
    }
    throw error;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
