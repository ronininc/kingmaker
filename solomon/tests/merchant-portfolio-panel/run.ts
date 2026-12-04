import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Operator Console Pass 1: the merchant-portfolio panel (framework-neutral core). Proves the pure
// renderer (row per merchant with type/model/status/currency, status dot, active count, empty/error/
// loading, XSS-escaped) and the DOM-only mount fetch→render with an injected fetch. Read-only.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'app/src/dashboard/components/merchant-portfolio-panel.ts'));
  const { renderMerchantPortfolioHTML, mountMerchantPortfolioPanel } = mod;

  const data = { items: [
    { id: 'm1', displayName: 'Ronin Inc', accountType: 'PORTFOLIO', operatingModel: 'GENERAL', status: 'ACTIVE', currency: 'USD' },
    { id: 'm2', displayName: 'Taquería <b>La Testigo</b>', accountType: 'CUSTOMER', operatingModel: 'PAYMENT_MERCHANT', status: 'SUSPENDED', currency: 'USD' },
    { id: 'm3', displayName: 'Oro Cloud', accountType: 'SUB_BUSINESS', operatingModel: 'ECOMMERCE', status: 'PENDING', currency: 'EUR' },
  ] };

  const html = renderMerchantPortfolioHTML(data);
  assert.ok(html.includes('Ronin Inc') && html.includes('Portfolio') && html.includes('mp-ok'), 'active portfolio merchant rendered');
  assert.ok(html.includes('mp-off'), 'a suspended merchant shows the off status class');
  assert.ok(html.includes('mp-warn'), 'a pending merchant shows the warn status class');
  assert.ok(html.includes('Payment Merchant') && html.includes('Ecommerce'), 'operating models are prettified');
  assert.ok(html.includes('<b>3</b> merchant') && html.includes('1</b> active'), 'header counts total + active');
  // XSS-safe: a hostile name is escaped, never injected as markup.
  assert.ok(html.includes('Taquería &lt;b&gt;La Testigo&lt;/b&gt;') && !html.includes('<b>La Testigo'), 'merchant name is HTML-escaped');
  // Shape tolerance: bare array and {accounts:[]} both work.
  assert.ok(renderMerchantPortfolioHTML([{ displayName: 'X', status: 'ACTIVE' }]).includes('X'), 'bare array accepted');
  assert.ok(renderMerchantPortfolioHTML({ accounts: [{ displayName: 'Y' }] }).includes('Y'), 'accounts-keyed shape accepted');
  // Empty / error / loading states.
  assert.ok(renderMerchantPortfolioHTML({ items: [] }).includes('No merchants'), 'empty state');
  assert.ok(renderMerchantPortfolioHTML(null, { error: 'boom' }).includes('boom'), 'error state surfaces the reason');
  assert.ok(renderMerchantPortfolioHTML(null).includes('Loading'), 'loading state before data');

  // Mount smoke: injected fetch + fake element, no real DOM.
  const el: any = { innerHTML: '' };
  let fetches = 0;
  const stop = mountMerchantPortfolioPanel(el, { fetchImpl: async () => { fetches += 1; return { ok: true, json: async () => ({ ok: true, data }) } as any; } });
  assert.ok(el.innerHTML.includes('Loading'), 'renders a loading frame immediately');
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(fetches === 1 && el.innerHTML.includes('Ronin Inc'), 'mount fetched once (no poll by default) and rendered');
  stop();

  // Failed fetch → honest error, no crash.
  const el2: any = { innerHTML: '' };
  const stop2 = mountMerchantPortfolioPanel(el2, { fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ ok: false, error: 'forbidden' }) } as any) });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(el2.innerHTML.includes('Couldn') && el2.innerHTML.includes('forbidden'), 'failed fetch shows an honest error');
  stop2();

  console.log('PASS merchant-portfolio-panel — Operator Console Pass 1: merchant book renders (type/model/status dot/currency, active count), shape-tolerant, XSS-escaped, empty/error/loading, DOM-only mount fetch→render (no poll) with honest failure');
  console.log('\nALL PASS — the operator sees the merchant portfolio, read-only, one shared panel core');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
