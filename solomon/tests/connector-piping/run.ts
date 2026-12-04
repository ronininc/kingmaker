#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { getArtifact, listArtifacts, putArtifact } from '../../server/src/storage/artifact-substrate.js';
import { ConnectorOrchestrationRuntime } from '../../server/src/runtime/connector-orchestration-runtime.js';
import {
  ConnectorPipingRuntime,
  type PipeAuthorization,
  type PipeConnector,
} from '../../server/src/runtime/connector-piping-runtime.js';

// CONNECTOR -> CONNECTOR PIPING — proof that one connector's OUTPUT artifact is
// governed, piped, and CONSUMED as the next connector's INPUT, with each hop
// recorded and every unauthorized/ill-formed hop failing closed.
//
// Gate-sensitive by construction — every assertion routes through the real
// ConnectorPipingRuntime, the real #1 artifact substrate, and the real
// ConnectorOrchestrationRuntime proposal/approval governance. There is NO real
// network: the two connectors are in-memory stubs and the pipe never calls
// executeApproved(), so no provider transport runs.
//
//   1. A checkout connector's order artifact is piped into a site/worker
//      connector, which CONSUMES the exact order payload and emits a site
//      artifact whose contents are DERIVED from that order.
//   2. The hop is GOVERNED: an orchestration proposal is created and APPROVED
//      (never EXECUTED — no network), and the hop's audit events are recorded.
//   3. An UNAUTHORIZED hop (no operator confirmation) fails closed: the proposal
//      is never approved and NO downstream artifact is produced.
//   4. A missing / cross-tenant upstream artifact fails closed.
//   5. A provenance mismatch (wrong source connector) fails closed.
//   6. A multi-hop pipeline records EACH hop and stops nowhere short of the end.

let passed = 0;
const check = (name: string, fn: () => void): void => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

interface OrderPayload {
  orderId: string;
  merchantName: string;
  currency: string;
  lineItems: Array<{ name: string; priceCents: number; qty: number }>;
  totalCents: number;
}

interface SitePayload {
  builtFromOrderId: string;
  merchantName: string;
  pages: Array<{ path: string; title: string; items: string[] }>;
  totalCents: number;
}

interface PublishPayload {
  publishedOrderId: string;
  url: string;
  pageCount: number;
}

// ── The site/worker connector: a STUB that CONSUMES the checkout order and
//    builds a receipt site from it. In-memory only; no network. ────────────────
const siteWorker: PipeConnector = {
  connectorId: 'site_worker',
  adapterId: 'os_terminal',
  actionKind: 'apply',
  outputKind: 'codegen_site',
  consume: ({ upstream }) => {
    const order = upstream.payload as OrderPayload;
    const site: SitePayload = {
      builtFromOrderId: order.orderId,
      merchantName: order.merchantName,
      pages: [
        {
          path: 'receipt.html',
          title: `${order.merchantName} receipt`,
          items: order.lineItems.map((li) => li.name),
        },
      ],
      totalCents: order.totalCents,
    };
    return { payload: site, ref: `worker://sites/${order.orderId}/receipt.html`, metadata: { generator: 'site_worker' } };
  },
};

// ── A second downstream connector: a publisher that CONSUMES the site config. ──
const publisher: PipeConnector = {
  connectorId: 'site_publisher',
  adapterId: 'os_terminal',
  actionKind: 'apply',
  outputKind: 'evidence_packet',
  consume: ({ upstream }) => {
    const site = upstream.payload as SitePayload;
    const published: PublishPayload = {
      publishedOrderId: site.builtFromOrderId,
      url: `https://vitos.example/${site.builtFromOrderId}`,
      pageCount: site.pages.length,
    };
    return { payload: published, metadata: { publisher: 'os_worker' } };
  },
};

const AUTHORIZED: PipeAuthorization = { operatorConfirmed: true, approvedBy: 'operator-a', approvalAuthMethod: 'ROOT_LOCAL' };

async function main(): Promise<void> {
  initDb();
  const tenantA = `pipe-a-${Date.now()}`;
  const tenantB = `pipe-b-${Date.now()}`;
  createTenant(tenantA, 'Connector Piping Tenant A', 'standard');
  createTenant(tenantB, 'Connector Piping Tenant B', 'standard');

  // Isolated orchestration store so this proof never touches the shared runtime.
  const orchestration = new ConnectorOrchestrationRuntime(
    join(tmpdir(), `connector-piping-store-${Date.now()}-${Math.random().toString(36).slice(2)}.json`),
  );
  orchestration.resetForTests();
  const pipe = new ConnectorPipingRuntime(orchestration);

  const order: OrderPayload = {
    orderId: 'ord_1001',
    merchantName: "Vito's",
    currency: 'USD',
    lineItems: [
      { name: 'Margherita', priceCents: 1400, qty: 2 },
      { name: 'Focaccia', priceCents: 700, qty: 1 },
    ],
    totalCents: 3500,
  };

  // The checkout connector has already run and stored its output in the #1 substrate.
  const orderArtifactId = putArtifact({
    tenantId: tenantA,
    kind: 'checkout_order',
    producedBy: 'checkout',
    payload: order,
    metadata: { source: 'clover-checkout' },
    producedByUserId: 'operator-a',
  });

  // ── 1. Authorized hop: checkout -> site_worker, B consumes A's payload ───────
  const single = pipe.pipe({
    tenantId: tenantA,
    userId: 'operator-a',
    sourceArtifactId: orderArtifactId,
    sourceConnectorId: 'checkout',
    stages: [siteWorker],
    authorization: AUTHORIZED,
  });

  check('a checkout->site_worker hop is authorized and produces a downstream artifact', () => {
    assert.equal(single.ok, true, 'the pipeline completed');
    assert.equal(single.hops.length, 1, 'one hop for one downstream stage');
    const hop = single.hops[0];
    assert.equal(hop.fromConnectorId, 'checkout');
    assert.equal(hop.toConnectorId, 'site_worker');
    assert.equal(hop.authorized, true, 'the hop was governed and approved');
    assert.ok(hop.producedArtifactId, 'an artifact was produced');
    assert.equal(single.finalArtifactId, hop.producedArtifactId, 'final artifact is the last stage output');
  });

  check('the site/worker connector CONSUMED the exact checkout order payload', () => {
    const siteId = single.finalArtifactId!;
    const siteArtifact = getArtifact<SitePayload>(siteId, tenantA);
    assert.ok(siteArtifact, 'the piped-into artifact is retrievable from the substrate');
    assert.equal(siteArtifact!.kind, 'codegen_site');
    assert.equal(siteArtifact!.producedBy, 'site_worker', 'provenance names the consuming connector');
    // The site was BUILT FROM the order — this is the actual consumption. If the
    // pipe did not hand A's payload to B, these fields would be undefined.
    assert.equal(siteArtifact!.payload?.builtFromOrderId, 'ord_1001', 'B read A\'s order id');
    assert.equal(siteArtifact!.payload?.merchantName, "Vito's", 'B read A\'s merchant');
    assert.equal(siteArtifact!.payload?.totalCents, 3500, 'B read A\'s total');
    assert.deepEqual(
      siteArtifact!.payload?.pages[0].items,
      ['Margherita', 'Focaccia'],
      'B rendered A\'s exact line items — real cross-connector consumption',
    );
    // The lineage is recorded on the produced artifact.
    assert.equal(siteArtifact!.metadata.pipedFromArtifactId, orderArtifactId, 'artifact points back at its input');
    assert.equal(siteArtifact!.metadata.pipedFromConnector, 'checkout');
    assert.equal(siteArtifact!.ref, 'worker://sites/ord_1001/receipt.html', 'ref survives the hop');
  });

  check('the hop is GOVERNED and audited — proposal APPROVED, never EXECUTED (no network)', () => {
    const hop = single.hops[0];
    assert.ok(hop.proposalId && hop.proposalId.length > 0, 'a governing proposal id is recorded');
    assert.ok(hop.auditIds.length >= 1, 'the hop recorded at least one audit event');
    const audits = orchestration.listAudits(tenantA).filter((event) => event.proposalId === hop.proposalId);
    const statuses = audits.map((event) => event.status);
    assert.ok(statuses.includes('PROPOSED'), 'the hop was proposed');
    assert.ok(statuses.includes('APPROVED'), 'the hop was approved by the authenticated operator');
    assert.ok(!statuses.includes('EXECUTED'), 'the pipe governs the handoff but never runs the network transport');
    // The substrate write is itself governed (hash-chained audit event).
    const siteArtifact = getArtifact(single.finalArtifactId!, tenantA);
    assert.ok(siteArtifact!.auditEventId && siteArtifact!.auditEventId.length > 0, 'produced artifact is backed by a governed audit event');
  });

  // ── 3. Unauthorized hop fails closed — no approval, no downstream artifact ────
  check('an UNAUTHORIZED hop fails closed: no approval, no artifact produced', () => {
    const beforeSites = listArtifacts({ tenantId: tenantA, producedBy: 'site_worker' }).length;
    const refused = pipe.pipe({
      tenantId: tenantA,
      userId: 'operator-a',
      sourceArtifactId: orderArtifactId,
      sourceConnectorId: 'checkout',
      stages: [siteWorker],
      authorization: { operatorConfirmed: false, approvedBy: '', approvalAuthMethod: 'ROOT_LOCAL' },
    });
    assert.equal(refused.ok, false, 'an unauthorized pipeline does not succeed');
    assert.equal(refused.finalArtifactId, null, 'no final artifact');
    const hop = refused.hops[0];
    assert.equal(hop.authorized, false, 'the hop was refused');
    assert.equal(hop.producedArtifactId, null, 'connector B never ran, so nothing was produced');
    const afterSites = listArtifacts({ tenantId: tenantA, producedBy: 'site_worker' }).length;
    assert.equal(afterSites, beforeSites, 'the substrate gained no artifact from the refused hop');
    const statuses = orchestration.listAudits(tenantA).filter((e) => e.proposalId === hop.proposalId).map((e) => e.status);
    assert.ok(!statuses.includes('APPROVED'), 'the refused hop was never approved');
  });

  // ── 4. Missing / cross-tenant upstream fails closed ──────────────────────────
  check('a missing upstream artifact fails closed', () => {
    assert.throws(
      () => pipe.pipeHop({
        tenantId: tenantA,
        userId: 'operator-a',
        upstreamArtifactId: 'sol_art_does_not_exist_0000',
        fromConnectorId: 'checkout',
        to: siteWorker,
        authorization: AUTHORIZED,
      }),
      /FAIL_CLOSED/,
    );
  });

  check('a cross-tenant upstream artifact fails closed — B cannot read A\'s artifact as another tenant', () => {
    // The order artifact belongs to tenantA; tenantB may not pipe it.
    assert.throws(
      () => pipe.pipeHop({
        tenantId: tenantB,
        userId: 'operator-b',
        upstreamArtifactId: orderArtifactId,
        fromConnectorId: 'checkout',
        to: siteWorker,
        authorization: { operatorConfirmed: true, approvedBy: 'operator-b', approvalAuthMethod: 'ROOT_LOCAL' },
      }),
      /FAIL_CLOSED/,
    );
  });

  // ── 5. Provenance mismatch fails closed ──────────────────────────────────────
  check('a provenance mismatch fails closed — the hop cannot lie about its source', () => {
    assert.throws(
      () => pipe.pipeHop({
        tenantId: tenantA,
        userId: 'operator-a',
        upstreamArtifactId: orderArtifactId, // actually produced by 'checkout'
        fromConnectorId: 'some_other_connector',
        to: siteWorker,
        authorization: AUTHORIZED,
      }),
      /FAIL_CLOSED/,
    );
  });

  // ── 6. Multi-hop pipeline records EACH hop ───────────────────────────────────
  check('a two-hop pipeline (checkout -> site_worker -> publisher) records each hop', () => {
    const chain = pipe.pipe({
      tenantId: tenantA,
      userId: 'operator-a',
      sourceArtifactId: orderArtifactId,
      sourceConnectorId: 'checkout',
      stages: [siteWorker, publisher],
      authorization: AUTHORIZED,
    });
    assert.equal(chain.ok, true, 'the whole chain completed');
    assert.equal(chain.hops.length, 2, 'each stage is one recorded hop');
    assert.equal(chain.hops[0].toConnectorId, 'site_worker');
    assert.equal(chain.hops[1].fromConnectorId, 'site_worker', 'hop 2 consumes hop 1\'s output');
    assert.equal(chain.hops[1].toConnectorId, 'site_publisher');
    assert.notEqual(chain.hops[0].proposalId, chain.hops[1].proposalId, 'each hop is its own governed proposal');
    assert.ok(chain.hops[0].authorized && chain.hops[1].authorized, 'both hops governed and approved');

    // The publisher genuinely consumed the site (which itself was built from the order).
    const published = getArtifact<PublishPayload>(chain.finalArtifactId!, tenantA);
    assert.ok(published, 'the final published artifact is retrievable');
    assert.equal(published!.producedBy, 'site_publisher');
    assert.equal(published!.payload?.publishedOrderId, 'ord_1001', 'the order id survived two hops of consumption');
    assert.equal(published!.payload?.pageCount, 1, 'the publisher counted the site page it received');
    assert.equal(published!.metadata.pipedFromConnector, 'site_worker', 'lineage records the immediate upstream connector');
  });

  console.log(`\nconnector-piping: ${passed}/${passed} passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
