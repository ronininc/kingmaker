#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  resolveAlibabaCredentials,
  signAlibabaRequest,
  mapAlibabaItemToQuote,
  toMinorUnits,
  fetchAlibabaQuotes,
} from '../../server/src/runtime/alibaba-quote-connector.js';
import { judgePremium, filterPremiumQuotes } from '../../server/src/runtime/supplier-negotiation.js';

const NOW = '2026-07-25T07:30:00.000Z';
const ENV = { ALIBABA_APP_KEY: 'key1', ALIBABA_APP_SECRET: 'secret1', ALIBABA_ACCESS_TOKEN: 'tok1' } as NodeJS.ProcessEnv;

function item(over: Record<string, unknown> = {}) {
  return {
    productId: 'p-100', subject: 'Smart Glasses', productUrl: 'https://www.alibaba.com/product-detail/p-100.html',
    price: '60.00', minOrderQuantity: 50, leadTime: 18,
    supplier: {
      companyId: 'c-1', companyName: 'Shenzhen Optics', isVerified: true, tradeAssurance: true,
      rating: '4.8', reviewCount: 320, yearsAsGoldSupplier: 7, authorizedReseller: true,
    },
    ...over,
  };
}

async function main(): Promise<void> {
  let passed = 0;

  // AQ-01: INERT WITHOUT CREDENTIALS — never scrapes, never invents.
  const unconfigured = resolveAlibabaCredentials({} as NodeJS.ProcessEnv);
  assert.equal(unconfigured.ok, false);
  if (!unconfigured.ok) {
    assert.equal(unconfigured.state, 'CONFIG_REQUIRED');
    assert.deepEqual(unconfigured.missing, ['ALIBABA_APP_KEY', 'ALIBABA_APP_SECRET', 'ALIBABA_ACCESS_TOKEN']);
    assert.match(unconfigured.guidance, /will not scrape/i);
  }
  const noCreds = await fetchAlibabaQuotes({ keyword: 'smart glasses', transport: async () => { throw new Error('must not be called'); }, env: {} as NodeJS.ProcessEnv });
  assert.equal(noCreds.ok, false);
  assert.equal(noCreds.state, 'CONFIG_REQUIRED');
  assert.equal(noCreds.quotes.length, 0);
  console.log('PASS AQ-01 no credentials → CONFIG_REQUIRED, zero quotes, transport never called');
  passed += 1;

  // AQ-02: signing is deterministic and secret-dependent.
  const sig = signAlibabaRequest({ b: '2', a: '1' }, 'secret1', '/x');
  assert.equal(sig, signAlibabaRequest({ a: '1', b: '2' }, 'secret1', '/x'), 'key order must not change the signature');
  assert.notEqual(sig, signAlibabaRequest({ a: '1', b: '2' }, 'secret2', '/x'), 'a different secret must change it');
  assert.match(sig, /^[0-9A-F]{32}$/);
  console.log('PASS AQ-02 request signing is deterministic, order-independent and secret-bound');
  passed += 1;

  // AQ-03: money conversion is exact integer minor units.
  assert.equal(toMinorUnits('60.00'), 6000);
  assert.equal(toMinorUnits(1.995), 200);
  assert.equal(toMinorUnits('abc'), undefined);
  assert.equal(toMinorUnits(-5), undefined);
  console.log('PASS AQ-03 prices convert to exact integer minor units; junk is rejected');
  passed += 1;

  // AQ-04: a complete listing maps to a fully evidenced quote.
  const mapped = mapAlibabaItemToQuote(item(), NOW);
  assert.equal(mapped.ok, true);
  if (mapped.ok) {
    assert.equal(mapped.quote.unitPriceMinor, 6000);
    assert.equal(mapped.quote.platform, 'alibaba');
    assert.equal(mapped.quote.supplierName, 'Shenzhen Optics');
    assert.equal(mapped.quote.rating, 4.8);
    assert.equal(judgePremium(mapped.quote).premium, true, 'a fully evidenced listing should clear the premium bar');
  }
  console.log('PASS AQ-04 a complete listing maps to a quote that clears the premium bar');
  passed += 1;

  // AQ-05: FAIL CLOSED — absent verification fields are NOT invented, so the
  // premium gate rejects the supplier instead of admitting it by omission.
  const thin = mapAlibabaItemToQuote(item({ supplier: { companyId: 'c-2', companyName: 'Unknown Co' } }), NOW);
  assert.equal(thin.ok, true);
  if (thin.ok) {
    assert.equal(thin.quote.supplierVerified, undefined);
    assert.equal(thin.quote.rating, undefined);
    const verdict = judgePremium(thin.quote);
    assert.equal(verdict.premium, false);
    assert.ok(verdict.failures.some((f) => /not platform-verified/.test(f)));
  }
  console.log('PASS AQ-05 unasserted verification fields stay undefined → supplier fails the premium gate');
  passed += 1;

  // AQ-06: unusable items are rejected, never coerced into a plausible quote.
  for (const [label, bad] of [
    ['no productId', item({ productId: '' })],
    ['no price', item({ price: null })],
    ['no supplier identity', item({ supplier: { companyName: 'Anon' } })],
  ] as const) {
    const res = mapAlibabaItemToQuote(bad, NOW);
    assert.equal(res.ok, false, `${label} must be rejected`);
  }
  console.log('PASS AQ-06 items lacking id, price or supplier identity are rejected, not coerced');
  passed += 1;

  // AQ-07: LIVE PATH — a real response yields quotes and reports what it skipped.
  const transport = async (req: { url: string }) => {
    assert.ok(req.url.includes('_aop_signature='), 'request must be signed');
    assert.ok(req.url.includes('keyword=smart+glasses') || req.url.includes('keyword=smart%20glasses'));
    assert.ok(!req.url.includes('secret1'), 'the app secret must never appear in the URL');
    return { status: 200, body: { result: { items: [item(), item({ productId: '' }), item({ productId: 'p-2', supplier: { companyId: 'c-9', companyName: 'Canton Vision', isVerified: true, tradeAssurance: true, rating: 4.6, reviewCount: 90, yearsAsGoldSupplier: 4, authorizedReseller: true }, price: '66.00' })] } } };
  };
  const live = await fetchAlibabaQuotes({ keyword: 'smart glasses', transport, env: ENV, now: () => NOW });
  assert.equal(live.ok, true);
  assert.equal(live.state, 'LIVE');
  assert.equal(live.quotes.length, 2);
  assert.equal(live.skipped.length, 1);
  console.log(`PASS AQ-07 live fetch signed correctly, returned ${live.quotes.length} quotes and disclosed ${live.skipped.length} skipped item(s)`);
  passed += 1;

  // AQ-08: provider/transport failures fail closed with a real reason.
  const http500 = await fetchAlibabaQuotes({ keyword: 'x', transport: async () => ({ status: 500, body: {} }), env: ENV });
  assert.equal(http500.ok, false);
  assert.equal(http500.state, 'PROVIDER_ERROR');
  assert.match(String(http500.reason), /HTTP 500/);
  const threw = await fetchAlibabaQuotes({ keyword: 'x', transport: async () => { throw new Error('socket closed'); }, env: ENV });
  assert.equal(threw.state, 'TRANSPORT_FAILED');
  assert.match(String(threw.reason), /socket closed/);
  const shapeless = await fetchAlibabaQuotes({ keyword: 'x', transport: async () => ({ status: 200, body: { unexpected: true } }), env: ENV });
  assert.equal(shapeless.ok, false);
  assert.equal(shapeless.quotes.length, 0);
  console.log('PASS AQ-08 HTTP error, transport throw and unexpected shape each fail closed with a stated reason');
  passed += 1;

  // AQ-09: END TO END — live quotes feed the premium filter, and only verified
  // suppliers survive into anything the founder would negotiate with.
  const withUnverified = await fetchAlibabaQuotes({
    keyword: 'x', env: ENV, now: () => NOW,
    transport: async () => ({ status: 200, body: { items: [item(), item({ productId: 'p-3', price: '30.00', supplier: { companyId: 'c-5', companyName: 'Bargain Trading', rating: 3.2 } })] } }),
  });
  assert.equal(withUnverified.quotes.length, 2);
  const { accepted, rejected } = filterPremiumQuotes(withUnverified.quotes);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].supplierName, 'Shenzhen Optics');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].quote.supplierName, 'Bargain Trading');
  console.log('PASS AQ-09 end to end: the cheaper unverified supplier is filtered out before any draft is written');
  passed += 1;

  console.log(`alibaba live quotes PASS (${passed}/9)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'alibaba quotes failed'); process.exit(1); });
