import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-desktop-commerce-')), 'data');

async function main(): Promise<void> {
  const { default: express } = await import('../../server/node_modules/express/index.js');
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { initWebsiteTargetStorage, getLatestCommerceResearchRun, listWebsiteTargets, saveCommerceResearchRun } = await import('../../server/src/storage/website-targets.js');
  const { commerceRuntimeRouter } = await import('../../server/src/routes/commerce-runtime.js');
  const { runCommerceMarketResearch } = await import('../../server/src/runtime/commerce-market-research.js');
  const { createGovernedTranslationDraft } = await import('../../server/src/runtime/governed-translation.js');
  const { buildJustInTimePurchaseProposal, qualifySupplierQuotes } = await import('../../server/src/runtime/commerce-supplier-operations.js');

  initDb();
  createTenant('primary', 'Desktop Commerce Operator');
  initWebsiteTargetStorage();

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', commerceRuntimeRouter);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { 'content-type': 'application/json', 'x-tenant-id': 'primary', 'x-solomon-tenant': 'primary' };

  async function call(path: string, method = 'GET', body?: Record<string, unknown>) {
    const response = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as any };
  }

  try {
    const ronin = await call('/api/website-targets', 'POST', {
      id: 'ronininc', label: 'Ronin Inc', url: 'https://ronininc.org/', updateMethod: 'POST',
      authMode: 'BEARER_ENV', credentialEnvKey: 'RONININC_UPDATE_TOKEN',
    });
    assert.equal(ronin.status, 201);
    assert.equal(ronin.body.data.target.kind, 'PERSONAL_SITE');
    assert.equal(ronin.body.data.secretStored, false);
    assert.match(ronin.body.data.auditEventId, /^sol_gme_/);

    for (let index = 1; index <= 9; index += 1) {
      const created = await call('/api/website-targets', 'POST', {
        id: `store-${index}`,
        label: `Commerce store ${index}`,
        url: `https://store-${index}.example.com/solomon-update`,
        updateMethod: 'PATCH',
        authMode: 'NONE',
      });
      assert.equal(created.status, 201);
      assert.equal(created.body.data.target.kind, 'COMMERCE_STORE');
    }

    const snapshot = await call('/api/website-targets');
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.body.data.targets.length, 10);
    assert.equal(snapshot.body.data.topology.commerceStoresConfigured, 9);
    assert.equal(snapshot.body.data.topology.personalSitesConfigured, 1);
    assert.equal(snapshot.body.data.remaining, 0);

    const overflow = await call('/api/website-targets', 'POST', { id: 'store-10', label: 'Overflow', url: 'https://overflow.example.com/update' });
    assert.equal(overflow.status, 409);
    const secondPersonal = await call('/api/website-targets', 'POST', { id: 'ronin-www', label: 'Duplicate personal slot', url: 'https://www.ronininc.org/update' });
    assert.equal(secondPersonal.status, 409);

    const tenantSwitch = await call('/api/website-targets', 'POST', { tenantId: 'other', id: 'other-store', label: 'Other', url: 'https://other.example.com/update' });
    assert.equal(tenantSwitch.status, 403);

    const mission = await call('/api/dropshipping/mission', 'POST', { storeId: 'store-9', objective: 'Research trends and operate my dropshipping store.' });
    assert.equal(mission.status, 201);
    assert.equal(mission.body.data.storeId, 'store-9');
    assert.equal(mission.body.data.selectedProduct, null);
    assert.equal(mission.body.data.profitGuaranteed, false);

    const updatePlan = await call('/api/website-update-plan', 'POST', { changeRequest: 'Update ronininc.org with links to all nine commerce stores.' });
    assert.equal(updatePlan.status, 200);
    assert.equal(updatePlan.body.data.targetId, 'ronininc');
    assert.equal(updatePlan.body.data.externalActionTaken, false);

    const timestamp = '2026-07-23T18:00:00.000Z';
    const records = [
      { id: 'source-a', tenantId: 'primary', userId: 'local-operator', url: 'https://publisher-a.example/report', purpose: 'test', timestamp, statusCode: 200, contentType: 'text/html', contentLength: 4000, extractionStatus: 'SOURCE_EXTRACTED' as const, extractedTextSample: 'Demand signal for a compact reusable travel organizer rose in current shopping coverage.', state: ['INTERNET_USED', 'SOURCE_EXTRACTED'], auditHash: 'audit-a', auditEventId: 'event-a' },
      { id: 'source-b', tenantId: 'primary', userId: 'local-operator', url: 'https://publisher-b.example/research', purpose: 'test', timestamp, statusCode: 200, contentType: 'text/html', contentLength: 5000, extractionStatus: 'SOURCE_EXTRACTED' as const, extractedTextSample: 'Independent current coverage reports interest in compact reusable travel organizers.', state: ['INTERNET_USED', 'SOURCE_EXTRACTED'], auditHash: 'audit-b', auditEventId: 'event-b' },
    ];
    let acquisitionIndex = 0;
    const research = await runCommerceMarketResearch({
      tenantId: 'primary', userId: 'local-operator', storeId: 'store-9', objective: 'Find current product theses', region: 'US', operatorApproved: true,
    }, {
      now: () => new Date(timestamp),
      acquire: (async () => ({ ok: true, sourceRecord: records[acquisitionIndex++] ?? records[1] })) as any,
      synthesize: (async () => ({
        ok: true, endpoint: 'http://127.0.0.1:11434', model: 'local-test-model', raw: '{}', latencyMs: 1,
        value: { candidates: [{ name: 'Reusable travel organizer', rationale: 'Two independently hosted current observations support qualifying this thesis.', demandSignals: ['Current interest appears in both observations.'], evidenceSourceIds: ['source-a', 'source-b'], unknowns: ['Supplier quality and landed cost remain unknown.'], saturationRisk: 'UNKNOWN' }] },
      })) as any,
    });
    assert.equal(research.status, 'EVIDENCE_READY');
    assert.equal(research.candidates.length, 1);
    assert.equal(research.selectedProduct, null);
    assert.equal(research.model.provider, 'LOCAL_OLLAMA');
    saveCommerceResearchRun(research);
    assert.equal(getLatestCommerceResearchRun('primary', 'store-9')?.id, research.id);

    let translationCall = 0;
    const translation = await createGovernedTranslationDraft({
      text: 'Unit price $12.50, margin 20%, delivery 14 days.',
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      purpose: 'supplier quote review',
    }, {
      generate: (async () => {
        translationCall += 1;
        return translationCall === 1
          ? { ok: true, endpoint: 'local-test', model: 'translation-test', raw: '{}', latencyMs: 1, value: { translatedText: '单价 $12.50，利润率 20%，交货期 14 天。', glossary: [{ source: 'Unit price', target: '单价' }], ambiguities: [] } }
          : { ok: true, endpoint: 'local-test', model: 'translation-test', raw: '{}', latencyMs: 1, value: { translatedText: 'Unit price $12.50, margin 20%, delivery 14 days.', glossary: [], ambiguities: [] } };
      }) as any,
    });
    assert.equal(translation.status, 'DRAFT_FOR_OPERATOR_REVIEW');
    assert.equal(translation.numericTokensPreserved, true);
    assert.equal(translation.bindingContractCreated, false);
    assert.equal(translation.externalMessageSent, false);
    assert.equal(translation.operatorApprovalRequired, true);

    const order = {
      orderId: 'paid-order-1', storeId: 'store-9', status: 'PAID' as const, productId: 'organizer', quantity: 1,
      revenueMinor: 10_000, platformAndPaymentFeesMinor: 300, returnAndFraudAllowanceMinor: 500,
    };
    const goodQuote = {
      quoteId: 'quote-good', supplierId: 'supplier-approved', supplierName: 'Approved supplier', productId: 'organizer', currency: 'USD',
      unitCostMinor: 2_500, shippingMinor: 500, dutyAndTaxMinor: 200, otherVariableCostMinor: 0,
      minimumOrderQuantity: 1, availableQuantity: 50, expiresAt: '2026-07-24T18:00:00.000Z',
      supplierApproved: true, translatedTermsApproved: true, paymentProtection: 'PROVIDER_PROTECTED' as const,
    };
    const qualification = qualifySupplierQuotes({
      order,
      quotes: [
        goodQuote,
        { ...goodQuote, quoteId: 'quote-low-margin', unitCostMinor: 7_000 },
        { ...goodQuote, quoteId: 'quote-high-moq', minimumOrderQuantity: 5 },
      ],
      now: new Date(timestamp),
    });
    assert.equal(qualification.status, 'SUPPLIER_OPTIONS_READY_FOR_OPERATOR_APPROVAL');
    assert.deepEqual(qualification.eligibleQuotes.map((quote) => quote.quoteId), ['quote-good']);
    assert.equal(qualification.eligibleQuotes[0].marginClass, 'TARGET_50_PLUS');
    assert.equal(qualification.rejectedQuotes.some((quote) => quote.reasons.includes('MARGIN_BELOW_20_PERCENT_FLOOR')), true);
    assert.equal(qualification.rejectedQuotes.some((quote) => quote.reasons.includes('ORDER_BELOW_VENDOR_MINIMUM')), true);
    const proposalClock = new Date(timestamp);
    const blockedPurchase = buildJustInTimePurchaseProposal({ order, quote: goodQuote, operatorApprovedSupplier: false, operatorApprovedPurchase: false, now: proposalClock });
    assert.equal(blockedPurchase.status, 'BLOCKED');
    assert.equal(blockedPurchase.externalPurchaseExecuted, false);
    const approvedProposal = buildJustInTimePurchaseProposal({ order, quote: goodQuote, operatorApprovedSupplier: true, operatorApprovedPurchase: true, now: proposalClock });
    assert.equal(approvedProposal.status, 'APPROVED_PROPOSAL_REQUIRES_PROVIDER_EXECUTION');
    assert.equal(approvedProposal.externalPurchaseExecuted, false);

    const qualificationRoute = await call('/api/commerce/suppliers/qualify', 'POST', { order, quotes: [goodQuote] });
    assert.equal(qualificationRoute.status, 200);
    assert.match(qualificationRoute.body.data.auditEventId, /^sol_gme_/);
    const blockedProposalRoute = await call('/api/commerce/orders/purchase-proposal', 'POST', { order, quote: goodQuote });
    assert.equal(blockedProposalRoute.status, 409);
    assert.match(blockedProposalRoute.body.data.auditEventId, /^sol_gme_/);

    assert.equal(listWebsiteTargets('primary').length, 10);
    const audit = getGovernanceStorage().read('desktopCommerce.audit', (database) => database.prepare(`
      SELECT payloadJson FROM governed_mutation_events
      WHERE tenantId = 'primary' AND operation = 'websiteTargets.upsert'
      ORDER BY sequence
    `).all()) as Array<{ payloadJson: string }>;
    assert.equal(audit.length, 10);
    assert.equal(audit.some((row) => row.payloadJson.includes('secret-never-store')), false);

    console.log('desktop commerce runtime: 10/10 personal targets, governed research, multilingual draft review, and paid-order margin/JIT gates proven');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
