#!/usr/bin/env tsx
// THE SUBSTRATE IS WIRED INTO THE LIVE DISPATCH — proof that a real planRoute
// execution PRODUCES an addressable artifact, and that a later route CONSUMES it.
//
// route-dispatch's execute() closures ran the engines and threw their output away:
// artifactId was a bare engine-local id (a project id, a customer id) or nothing,
// and nothing downstream could go and fetch "the thing that route just made". This
// wires putArtifact/getArtifact into planRoute's live execute paths, so:
//
//   - a genuine execution (executed === true) is written to the substrate and its
//     addressable id is threaded back onto RouteExecution.artifactId;
//   - a route that runs with activeArtifactId set READS that prior artifact via
//     getArtifact (tenant-scoped) and feeds it in as input context + lineage.
//
// Gate-sensitive by construction — every assertion rides the REAL planRoute,
// the REAL execute() closures, and the REAL artifact substrate against SQLite.
// There is NO network and NO device actuation: the `create` (poster-design)
// execute composes a deterministic SVG locally, and the substrate write is local
// governed SQLite. Unwire the substrate (drop the putArtifact, or drop the
// getArtifact read) and these fail.
//
// NOTE: this proof used to ride `fabrication`, but fabrication is now PLAN_ONLY
// (executed:false) and correctly persists NOTHING — so the genuinely-executing,
// pure-local `create` route is the substrate producer here instead.
//
//   1. PRODUCER: planRoute('create') → READY → execute() puts an artifact and
//      returns its addressable substrate id; the artifact is retrievable, typed,
//      and provenance-stamped with the producing route.
//   2. CONSUMER: planRoute('create', activeArtifactId = producer id) → execute()
//      READ the upstream artifact via getArtifact and fed its EXACT payload through
//      as lineage on the artifact it produced. A distinct downstream id, not the
//      producer's — real consumption, not a rename.
//   3. CROSS-ENGINE: a codegen_site artifact is consumed by a create run — the
//      consumer records the upstream KIND and PAYLOAD it read, proving the input
//      lane is engine-agnostic.
//   4. FAIL CLOSED: a consumer under a DIFFERENT tenant reading the same id gets
//      nothing — the substrate read is tenant-scoped, so no lineage is recorded.

// NOTE (creative-direction gate): since 693ced3a the create lane is honestly NEEDS
// human.media.<field> until the operator has given six pieces of creative direction
// (HUMAN_TASTE_IS_AUTHORITY), and that brief is per tenant + task. executeReady answers it
// through the real spoken-reply slot path (tests/_support/operator-creative-direction.ts)
// before asserting READY, so the gate is driven per tenant, never bypassed.

import { strict as assert } from 'node:assert';
import { planWithOperatorDirection } from '../_support/operator-creative-direction.js';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { planRoute } from '../../server/src/runtime/route-dispatch.js';
import { getArtifact, putArtifact } from '../../server/src/storage/artifact-substrate.js';

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

const ctxFor = (tenantId: string, transcript: string, activeArtifactId?: string) => ({
  tenantId,
  userId: 'operator',
  conversationId: 'artifact-live-wire',
  transcript,
  activeArtifactId,
});

// Concepts the create (poster-design) engine plans and executes (READY) into a real
// local SVG artifact. Producer and consumer use DIFFERENT subjects on purpose: the
// poster's native id is a deterministic content-hash stem, so a shared subject would
// revise-in-place (same substrate id) and defeat the "distinct downstream id" proof.
const CREATE_PRODUCE = 'design a flyer for Vito\'s Pizza';
const CREATE_CONSUME = 'design a poster for Mesa Tacos';

async function executeReady(route: 'create' | 'fabrication' | 'crm' | 'codegen' | 'connector', tenantId: string, transcript: string, activeArtifactId?: string) {
  const { plan } = await planWithOperatorDirection(planRoute, route, ctxFor(tenantId, transcript, activeArtifactId));
  assert.equal(plan.kind, 'READY', `${route} did not become actionable: ${plan.kind}`);
  if (plan.kind !== 'READY') throw new Error('unreachable');
  return plan.execute();
}

async function main(): Promise<void> {
  initDb();
  const tenantA = `alw-a-${Date.now()}`;
  const tenantB = `alw-b-${Date.now()}`;
  createTenant(tenantA, 'Artifact Live Wire Tenant A', 'standard');
  createTenant(tenantB, 'Artifact Live Wire Tenant B', 'standard');

  // ── 1. PRODUCER: a live execution writes an addressable artifact ─────────────
  const produced = await executeReady('create', tenantA, CREATE_PRODUCE);
  let producerId = '';
  await check('a PRODUCER route execution puts an artifact and returns its substrate id', () => {
    assert.equal(produced.executed, true, 'the engine genuinely executed');
    assert.equal(typeof produced.artifactId, 'string', 'an addressable id is threaded onto the result');
    producerId = produced.artifactId as string;
    // The id is a REAL substrate id — it resolves in the store to the exact typed
    // record this route produced. A bare engine-local id would not.
    const record = getArtifact(producerId, tenantA);
    assert.ok(record, 'the produced id resolves to a stored artifact');
    assert.equal(record!.kind, 'titan_media', 'stored under the route-mapped kind');
    assert.equal(record!.producedBy, 'create', 'provenance names the producing route');
    assert.equal((record!.payload as { route?: string }).route, 'create');
    // Standalone producer consumed nothing.
    assert.equal((record!.payload as { consumedArtifactId?: string | null }).consumedArtifactId, null);
    assert.ok(record!.auditEventId.length > 0, 'the substrate write is governed (audit event)');
  });

  // ── 2. CONSUMER: a later route READS the producer's artifact via getArtifact ──
  const consumed = await executeReady('create', tenantA, CREATE_CONSUME, producerId);
  await check('a CONSUMER route reads the upstream artifact via getArtifact and feeds it through', () => {
    assert.equal(consumed.executed, true);
    const consumerId = consumed.artifactId as string;
    assert.equal(typeof consumerId, 'string');
    // Real consumption, not a rename: a fresh downstream id, distinct from the input.
    assert.notEqual(consumerId, producerId, 'the consumer produced its own artifact, not the producer\'s');
    const record = getArtifact(consumerId, tenantA);
    assert.ok(record, 'the consumer artifact is retrievable');
    const payload = record!.payload as { consumedArtifactId?: string; consumedKind?: string; consumedPayload?: unknown };
    // The ONLY way consumedArtifactId is the producer id is if getArtifact(producerId)
    // returned the real record during the consuming execution.
    assert.equal(payload.consumedArtifactId, producerId, 'the consumer recorded the exact upstream id it read');
    assert.equal(payload.consumedKind, 'titan_media', 'it read the upstream KIND, not just the id');
    // The upstream payload was fed through verbatim — deep-equal to what the store holds.
    const upstream = getArtifact(producerId, tenantA);
    assert.deepEqual(payload.consumedPayload, upstream!.payload, 'the exact upstream payload was fed in as input');
    // Lineage is also on the metadata for consumers that filter on it.
    assert.equal((record!.metadata as { consumedArtifactId?: string }).consumedArtifactId, producerId);
    assert.equal((record!.metadata as { consumedFrom?: string }).consumedFrom, 'create');
  });

  // ── 3. CROSS-ENGINE: a create run consumes a codegen_site artifact ───────────
  // The upstream is produced by a different engine role; the input lane does not
  // care which engine wrote it — it hands the typed payload to the consumer.
  const codegenSiteId = putArtifact({
    tenantId: tenantA,
    kind: 'codegen_site',
    producedBy: 'codegen',
    payload: { projectName: 'sensor-portal', files: [{ path: 'index.html', contentHash: 'beef01' }] },
    metadata: { nativeArtifactId: 'codegen_sensor_portal' },
    producedByUserId: 'operator',
  });
  const crossConsumed = await executeReady('create', tenantA, CREATE_CONSUME, codegenSiteId);
  await check('the input lane is engine-agnostic — a create run consumes a codegen_site', () => {
    const record = getArtifact(crossConsumed.artifactId as string, tenantA);
    const payload = record!.payload as { consumedArtifactId?: string; consumedKind?: string; consumedPayload?: { projectName?: string } };
    assert.equal(payload.consumedArtifactId, codegenSiteId, 'the create run read the codegen artifact');
    assert.equal(payload.consumedKind, 'codegen_site', 'the upstream kind is carried across the engine boundary');
    assert.equal(payload.consumedPayload?.projectName, 'sensor-portal', 'the upstream payload crossed engines intact');
  });

  // ── 4. FAIL CLOSED: a cross-tenant consumer reads nothing ────────────────────
  const foreign = await executeReady('create', tenantB, CREATE_CONSUME, producerId);
  await check('a cross-tenant consumer cannot read another tenant\'s artifact (fail closed)', () => {
    // tenant B ran with tenant A's artifact id — getArtifact is tenant-scoped, so the
    // read returns null and NO lineage is recorded. The id is never leaked.
    const record = getArtifact(foreign.artifactId as string, tenantB);
    const payload = record!.payload as { consumedArtifactId?: string | null };
    assert.equal(payload.consumedArtifactId, null, 'no cross-tenant lineage — the read failed closed');
    // And tenant B's read of tenant A's producer id is itself null.
    assert.equal(getArtifact(producerId, tenantB), null, 'tenant B cannot resolve tenant A\'s id at all');
  });

  console.log(`\nartifact-live-wire: ${passed}/${passed} passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
