import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Operator Console Pass 2a: the merchant-workflows panel (framework-neutral core). Proves the pure
// renderer (row per workflow with state dot, current step X/Y, awaiting-approval count, empty/error/
// loading, XSS-escaped) and the DOM-only mount fetch→render with an injected fetch. Read-only.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'app/src/dashboard/components/merchant-workflows-panel.ts'));
  const { renderMerchantWorkflowsHTML, mountMerchantWorkflowsPanel } = mod;

  const data = { items: [
    { workflowId: 'w1', objective: 'Onboard <b>Taco</b> merchant', state: 'AWAITING_APPROVAL', currentStep: 'Verify menu', currentStepIndex: 1, stepCount: 4 },
    { workflowId: 'w2', objective: 'Migrate site', state: 'COMPLETED', currentStep: null, currentStepIndex: 3, stepCount: 4 },
    { workflowId: 'w3', objective: 'Refund run', state: 'BLOCKED', currentStep: 'Await evidence', currentStepIndex: 0, stepCount: 2 },
  ] };

  const html = renderMerchantWorkflowsHTML(data);
  assert.ok(html.includes('wf-warn') && html.includes('Awaiting Approval'), 'awaiting-approval workflow shows warn state');
  assert.ok(html.includes('wf-ok') && html.includes('Completed'), 'completed workflow shows ok state');
  assert.ok(html.includes('wf-off') && html.includes('Blocked'), 'blocked workflow shows off state');
  assert.ok(html.includes('2/4'), 'current step index/count rendered');
  assert.ok(html.includes('<b>3</b> workflow') && html.includes('1</b> awaiting approval'), 'header counts total + awaiting');
  assert.ok(html.includes('Onboard &lt;b&gt;Taco&lt;/b&gt;') && !html.includes('<b>Taco'), 'objective is HTML-escaped');
  assert.ok(renderMerchantWorkflowsHTML([{ objective: 'Z', state: 'IN_PROGRESS' }]).includes('Z'), 'bare array accepted');
  assert.ok(renderMerchantWorkflowsHTML({ items: [] }).includes('No workflows'), 'empty state');
  assert.ok(renderMerchantWorkflowsHTML(null, { error: 'nope' }).includes('nope'), 'error state');
  assert.ok(renderMerchantWorkflowsHTML(null).includes('Loading'), 'loading state');

  // Mount smoke: injected fetch + fake element.
  const el: any = { innerHTML: '' };
  let fetches = 0;
  const stop = mountMerchantWorkflowsPanel(el, { fetchImpl: async () => { fetches += 1; return { ok: true, json: async () => ({ ok: true, data }) } as any; } });
  assert.ok(el.innerHTML.includes('Loading'), 'immediate loading frame');
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(fetches === 1 && el.innerHTML.includes('Migrate site'), 'mount fetched once and rendered');
  stop();

  console.log('PASS merchant-workflows-panel — Operator Console Pass 2a: workflow list renders (state dot, current step X/Y, awaiting count), shape-tolerant, XSS-escaped, empty/error/loading, DOM-only mount; read-only');
  console.log('\nALL PASS');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
