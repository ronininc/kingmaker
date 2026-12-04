#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// CONNECTOR PIPING — LIVE CONNECTOR.
//
// BUILD #2 proof: a REAL connector (the Cloudflare Pages deploy connector) implements
// the connector-piping produce/consume hook. Its OWN hook logic runs THROUGH the
// ConnectorPipingRuntime — governed by a real orchestration proposal/approval and
// audited — consuming a codegen_site artifact from the #1 substrate and producing a
// hash-pinned connector_result deployment plan. No live external HTTP call is made:
// the pipe's consume hook is in-memory (fs stat only), and the operator-gated live
// deploy is exercised against a STUBBED wrangler transport (like merchant-write,
// which is proven against governed transport while the live write needs a real
// account). It honestly fails closed / holds when unauthenticated.
//
//   CPL-01  codegen_site -> cloudflare-pages consumer: the REAL connector consumes
//           the exact project + hash and produces a connector_result plan.
//   CPL-02  the hop is GOVERNED + audited (PROPOSED + APPROVED), never EXECUTED,
//           and no wrangler transport ran during the pipe.
//   CPL-03  an UNAUTHORIZED hop holds: no approval, no artifact produced.
//   CPL-04  a hash-mismatched / unpinned codegen_site fails closed (no plan).
//   CPL-05  the live deploy stays operator-gated: unconfirmed => APPROVAL_REQUIRED
//           with zero wrangler calls; confirmed => governed transport runs against
//           the STUBBED wrangler and returns a live URL, audited.

let passed = 0;
const check = (name: string, fn: () => void | Promise<void>): Promise<void> => {
  return Promise.resolve(fn()).then(() => {
    passed += 1;
    console.log(`  ok  ${name}`);
  });
};

const PROJECT_ID = 'donatita-cafe-site';
// The CodeGen-declared validated content hash (fixture). The deploy logic pins to
// it; both the on-disk proof and the codegen_site artifact must agree on it.
const CONTENT_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'solomon-connector-piping-live-'));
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

  // A STUBBED wrangler binary — the transport boundary. It performs no network and
  // records every invocation so the proof can assert exactly when (and whether) the
  // wire ran. The pipe never calls it; only the operator-gated live deploy does.
  writeFileSync(wrangler, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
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
  if (!fs.existsSync(path.join(stage, 'index.html'))) process.exit(31);
  const forbidden = ['.env','solomon-codegen-proof.json','package.json','README.md'];
  if (forbidden.some((name) => fs.existsSync(path.join(stage, name)))) process.exit(32);
  process.stdout.write('Deployment complete: https://cpl-donatita.pages.dev\\n');
} else process.exit(33);
`);
  chmodSync(wrangler, 0o755);

  const [
    { initDb },
    { createTenant },
    { getArtifact, listArtifacts, putArtifact },
    { ConnectorOrchestrationRuntime },
    { ConnectorPipingRuntime },
    { cloudflarePagesPipeConnector },
    { deployCodegenProjectToCloudflare },
  ] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/artifact-substrate.js'),
    import('../../server/src/runtime/connector-orchestration-runtime.js'),
    import('../../server/src/runtime/connector-piping-runtime.js'),
    import('../../server/src/runtime/cloudflare-pages-pipe-connector.js'),
    import('../../server/src/runtime/cloudflare-pages-deployment.js'),
  ]);

  try {
    initDb();
    const tenantId = 'primary';
    createTenant(tenantId, 'Connector Piping Live Tenant', 'standard');

    // ── A REAL, on-disk CodeGen static-site project + validated proof manifest.
    //    The Cloudflare connector's REAL staging/validation logic runs against it. ──
    const projectRoot = join(dataRoot, 'codegen-projects', tenantId, PROJECT_ID);
    mkdirSync(projectRoot, { recursive: true });
    writeFileSync(join(projectRoot, 'index.html'), '<!doctype html><html><head><title>Donatita</title></head><body><h1>Donatita Cafe</h1></body></html>');
    writeFileSync(join(projectRoot, 'styles.css'), 'body{font-family:system-ui;margin:0}');
    // Private build files that must NEVER become public even though the operator
    // approved hosting the site — the real public-file filter must exclude them.
    writeFileSync(join(projectRoot, '.env'), 'SECRET=do-not-ship');
    writeFileSync(join(projectRoot, 'package.json'), JSON.stringify({ name: PROJECT_ID, private: true }));
    writeFileSync(join(projectRoot, 'solomon-codegen-proof.json'), JSON.stringify({
      projectId: PROJECT_ID,
      projectName: 'Donatita Cafe',
      projectType: 'static_site',
      filePaths: ['.env', 'index.html', 'package.json', 'styles.css'],
      outputTruth: 'TESTED',
      contentHash: CONTENT_HASH,
    }, null, 2));

    // ── The codegen_site artifact CodeGen published into the #1 substrate, pinning
    //    its native project id and validated content hash. ──
    const codegenArtifactId = putArtifact({
      tenantId,
      kind: 'codegen_site',
      producedBy: 'codegen',
      payload: {
        route: 'codegen',
        nativeArtifactId: PROJECT_ID,
        contentHash: CONTENT_HASH,
        spoken: 'Built the Donatita Cafe static site.',
        transcript: 'Build a static site for Donatita Cafe.',
      },
      metadata: { nativeArtifactId: PROJECT_ID, contentHash: CONTENT_HASH },
      producedByUserId: 'operator',
    });
    assert.match(codegenArtifactId, /^sol_art_/, 'the codegen_site artifact has a substrate id');

    // Isolated orchestration store so the pipe governance never touches shared state.
    const orchestration = new ConnectorOrchestrationRuntime(join(root, 'orchestration-store.json'));
    orchestration.resetForTests();
    const pipe = new ConnectorPipingRuntime(orchestration);
    const connector = cloudflarePagesPipeConnector({ cloudflareProjectName: 'cpl-donatita', branch: 'main' });
    const AUTHORIZED = { operatorConfirmed: true, approvedBy: 'operator-a', approvalAuthMethod: 'ROOT_LOCAL' as const };

    // ── CPL-01 — the REAL connector consumes the codegen_site and emits a plan ──
    const result = pipe.pipe({
      tenantId,
      userId: 'operator',
      sourceArtifactId: codegenArtifactId,
      sourceConnectorId: 'codegen',
      stages: [connector],
      authorization: AUTHORIZED,
    });
    await check('CPL-01 codegen_site -> cloudflare-pages consumer produces a hash-pinned deployment plan', () => {
      assert.equal(result.ok, true, 'the pipeline completed');
      assert.equal(result.hops.length, 1, 'one hop for one downstream connector');
      const hop = result.hops[0];
      assert.equal(hop.fromConnectorId, 'codegen');
      assert.equal(hop.toConnectorId, 'cloudflare-pages');
      assert.equal(hop.authorized, true, 'the hop was governed and approved');
      assert.ok(hop.producedArtifactId, 'a downstream artifact was produced');
      assert.equal(result.finalArtifactId, hop.producedArtifactId);

      const planArtifact = getArtifact<{
        connector: string; live: boolean; operatorGated: boolean;
        preparedDeployment: { target: string; projectId: string; contentHash: string; publicFiles: string[]; fileCount: number; outputTruth: string; projectType: string; deployArgs: string[] };
      }>(result.finalArtifactId!, tenantId);
      assert.ok(planArtifact, 'the produced plan is retrievable from the substrate');
      assert.equal(planArtifact!.kind, 'connector_result', 'a real connector result kind');
      assert.equal(planArtifact!.producedBy, 'cloudflare-pages', 'provenance names the deploy connector');
      const plan = planArtifact!.payload!;
      // The plan was DERIVED from the codegen_site artifact — real consumption.
      assert.equal(plan.connector, 'cloudflare-pages');
      assert.equal(plan.live, false, 'the plan is honestly not-yet-live');
      assert.equal(plan.operatorGated, true, 'the live upload stays operator-gated');
      assert.equal(plan.preparedDeployment.projectId, PROJECT_ID, 'consumed the codegen project id');
      assert.equal(plan.preparedDeployment.contentHash, CONTENT_HASH, 'pinned the validated content hash');
      assert.equal(plan.preparedDeployment.target, 'cpl-donatita');
      assert.equal(plan.preparedDeployment.projectType, 'static_site');
      assert.equal(plan.preparedDeployment.outputTruth, 'TESTED');
      // The REAL public-file filter ran: public assets kept, private build files dropped.
      assert.deepEqual([...plan.preparedDeployment.publicFiles].sort(), ['index.html', 'styles.css']);
      assert.equal(plan.preparedDeployment.fileCount, 2);
      assert.ok(!plan.preparedDeployment.publicFiles.includes('.env'), 'secret env never becomes public');
      assert.ok(!plan.preparedDeployment.publicFiles.includes('package.json'), 'build manifest never becomes public');
      assert.ok(plan.preparedDeployment.deployArgs.includes('--commit-hash'), 'the governed wrangler argv pins the hash');
      assert.ok(plan.preparedDeployment.deployArgs.includes(CONTENT_HASH));
      assert.ok(plan.preparedDeployment.deployArgs.includes('cpl-donatita'));
      // Lineage back to the consumed codegen_site artifact.
      assert.equal(planArtifact!.metadata.pipedFromArtifactId, codegenArtifactId, 'plan points back at its input');
      assert.equal(planArtifact!.metadata.pipedFromConnector, 'codegen');
    });

    // ── CPL-02 — governed + audited, never EXECUTED, no wrangler ran ──
    await check('CPL-02 the hop is governed + audited (PROPOSED+APPROVED, never EXECUTED); no wrangler ran', () => {
      const hop = result.hops[0];
      assert.ok(hop.proposalId.length > 0, 'a governing proposal id is recorded');
      assert.ok(hop.auditIds.length >= 1, 'the hop recorded at least one audit event');
      const statuses = orchestration.listAudits(tenantId).filter((e) => e.proposalId === hop.proposalId).map((e) => e.status);
      assert.ok(statuses.includes('PROPOSED'), 'proposed');
      assert.ok(statuses.includes('APPROVED'), 'approved by the authenticated operator');
      assert.ok(!statuses.includes('EXECUTED'), 'the pipe governs the handoff but never runs the connector transport');
      const planArtifact = getArtifact(result.finalArtifactId!, tenantId);
      assert.ok(planArtifact!.auditEventId.length > 0, 'the produced plan is backed by a governed audit event');
      // The pipe's consume hook is in-memory: the stubbed wrangler was never invoked.
      assert.ok(!existsSync(commandLog), 'no wrangler transport ran during the governed pipe hop');
    });

    // ── CPL-03 — an unauthorized hop holds (fail closed) ──
    await check('CPL-03 an UNAUTHORIZED hop holds: no approval, no artifact produced', () => {
      const before = listArtifacts({ tenantId, producedBy: 'cloudflare-pages' }).length;
      const refused = pipe.pipe({
        tenantId,
        userId: 'operator',
        sourceArtifactId: codegenArtifactId,
        sourceConnectorId: 'codegen',
        stages: [connector],
        authorization: { operatorConfirmed: false, approvedBy: '', approvalAuthMethod: 'ROOT_LOCAL' },
      });
      assert.equal(refused.ok, false, 'an unauthorized pipeline does not succeed');
      assert.equal(refused.finalArtifactId, null, 'no final artifact');
      assert.equal(refused.hops[0].authorized, false, 'the hop was refused');
      assert.equal(refused.hops[0].producedArtifactId, null, 'the connector never ran');
      const after = listArtifacts({ tenantId, producedBy: 'cloudflare-pages' }).length;
      assert.equal(after, before, 'the substrate gained no plan from the refused hop');
      const statuses = orchestration.listAudits(tenantId).filter((e) => e.proposalId === refused.hops[0].proposalId).map((e) => e.status);
      assert.ok(!statuses.includes('APPROVED'), 'the refused hop was never approved');
    });

    // ── CPL-04 — a hash-mismatched / unpinned codegen_site fails closed ──
    await check('CPL-04 a hash-mismatched or unpinned codegen_site fails closed (no plan)', () => {
      const wrongHash = putArtifact({
        tenantId, kind: 'codegen_site', producedBy: 'codegen',
        payload: { nativeArtifactId: PROJECT_ID, contentHash: 'deadbeef'.repeat(8) },
        metadata: { nativeArtifactId: PROJECT_ID }, producedByUserId: 'operator',
      });
      assert.throws(() => pipe.pipeHop({
        tenantId, userId: 'operator', upstreamArtifactId: wrongHash, fromConnectorId: 'codegen',
        to: connector, authorization: AUTHORIZED,
      }), /HASH_MISMATCH/, 'a hash that does not match the validated proof is refused');

      const unpinned = putArtifact({
        tenantId, kind: 'codegen_site', producedBy: 'codegen',
        payload: { nativeArtifactId: PROJECT_ID }, metadata: {}, producedByUserId: 'operator',
      });
      assert.throws(() => pipe.pipeHop({
        tenantId, userId: 'operator', upstreamArtifactId: unpinned, fromConnectorId: 'codegen',
        to: connector, authorization: AUTHORIZED,
      }), /FAIL_CLOSED/, 'a codegen_site that pins no validated hash is refused');
    });

    // ── CPL-05 — the live deploy stays operator-gated; governed transport is proven
    //    against the stubbed wrangler, never a live external call. ──
    assert.ok(!existsSync(commandLog), 'no wrangler ran before the operator-gated deploy');
    const held = deployCodegenProjectToCloudflare({
      tenantId, userId: 'operator', projectId: PROJECT_ID, cloudflareProjectName: 'cpl-donatita',
      expectedContentHash: CONTENT_HASH, operatorConfirmed: false,
    });
    await check('CPL-05a unconfirmed live deploy holds at APPROVAL_REQUIRED with zero wrangler calls', () => {
      assert.equal(held.executed, false, 'nothing executed without operator confirmation');
      assert.equal(held.state, 'APPROVAL_REQUIRED');
      assert.ok(!existsSync(commandLog), 'the unconfirmed deploy invoked no wrangler transport');
    });

    const deployed = deployCodegenProjectToCloudflare({
      tenantId, userId: 'operator', projectId: PROJECT_ID, cloudflareProjectName: 'cpl-donatita',
      expectedContentHash: CONTENT_HASH, operatorConfirmed: true, createProjectIfMissing: true,
      sessionId: 'connector-piping-live',
    });
    await check('CPL-05b confirmed live deploy runs the governed transport (stubbed) and returns a live URL', () => {
      assert.equal(deployed.executed, true, 'the operator-confirmed deploy executed');
      assert.equal(deployed.state, 'DEPLOYED');
      assert.match(String(deployed.deploymentUrl), /https:\/\/[^\s]+\.pages\.dev/, 'a live URL came back from the transport');
      assert.equal(deployed.contentHash, CONTENT_HASH, 'the deployment was pinned to the validated hash');
      // The stubbed transport ACTUALLY ran — governed transport is proven, no live call.
      const calls = readFileSync(commandLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
      assert.ok(calls.some((a) => a.join(' ') === 'pages project list --json'), 'readiness verified the operator wrangler profile');
      assert.ok(calls.some((a) => a[0] === 'pages' && a[1] === 'deploy'), 'the validated bundle was uploaded through the transport');
      assert.ok(calls.filter((a) => a[0] === 'pages' && a[1] === 'deploy').every((a) => a.includes('--commit-hash')), 'the upload is pinned to its content hash');
    });

    console.log(`\nCONNECTOR PIPING LIVE: ${passed}/${passed} PASSED`);
    // Clean up, then exit(0) synchronously. The logger opens an append stream under
    // this temp root at import time, so we must terminate before its async flush can
    // race the just-removed directory (otherwise a late write throws ENOENT).
    rmSync(root, { recursive: true, force: true });
    process.exit(0);
  } catch (error) {
    console.error(error);
    rmSync(root, { recursive: true, force: true });
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
