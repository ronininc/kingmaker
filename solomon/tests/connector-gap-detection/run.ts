#!/usr/bin/env tsx
// CONNECTOR-GAP-DETECTION — Solomon realizes it needs a connector it doesn't have.
//
// Operator: "sometimes I ask Solomon to do stuff, and it's completely unable to realize that it
// needs a new connector and doesn't have one." A request naming Shopify/QuickBooks/Stripe used to
// resolve to nothing (connectorAction only knew the built-ins) and fell through to a generic
// "which service?" or misrouted. Now a named service + action routes to the connector lane, and
// the lane NAMES the missing connector. These assertions pin: recognition (with action gating so
// questions/CodeGen are not stolen), routing, and the gap NEEDS message.

import assert from 'node:assert/strict';
import { recognizeConnectorService } from '../../server/src/runtime/connector-service-vocabulary.js';
import { resolveConnectorGap } from '../../server/src/runtime/route-dispatch.js';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function main(): void {
  // ── Recognition: a named third-party service + action is understood; builtIn flag is honest. ──
  const shopify = recognizeConnectorService('sync my Shopify inventory');
  check('CG-01 an unconfigured named service + action is recognized', shopify?.serviceId === 'shopify' && shopify.builtIn === false);
  check('CG-02 a built-in service is recognized as builtIn', recognizeConnectorService('read my Clover inventory')?.builtIn === true);

  // ── Action gating: a bare mention (a question) and a CodeGen build are NOT connector tasks. ──
  check('CG-03 "what is Shopify?" is NOT a connector task (no action/possessive)', recognizeConnectorService('what is Shopify?') === null);
  check('CG-04 "build a Shopify store" is NOT a connector task (build is CodeGen)', recognizeConnectorService('build a Shopify store') === null);

  // ── Routing: the gap request reaches the connector lane; the non-connector ones don't. ──
  check('CG-05 "post my new arrivals to Shopify" routes to connector', inferWorkflowRoute('post my new arrivals to Shopify', 'UNKNOWN') === 'connector');
  check('CG-06 "reconcile my QuickBooks invoices" routes to connector', inferWorkflowRoute('reconcile my QuickBooks invoices', 'UNKNOWN') === 'connector');
  check('CG-07 "what is Shopify?" stays a question, not connector', inferWorkflowRoute('what is Shopify?', 'UNKNOWN') === 'question');
  check('CG-08 "build a Shopify store" stays CodeGen, not connector', inferWorkflowRoute('build a Shopify store', 'UNKNOWN') === 'codegen');

  // ── The gap NEEDS: names the missing connector; a built-in service yields no gap. ──
  const gap = resolveConnectorGap('sync my Shopify inventory');
  check('CG-09 an unconfigured service produces a gap NEEDS that NAMES the connector',
    gap?.kind === 'NEEDS' && gap.slotId === 'connector.setup' && /Shopify/.test(gap.question) && /connector settings/i.test(gap.question));
  check('CG-10 a built-in service produces NO gap (connectorAction handles it)', resolveConnectorGap('read my Clover inventory') === null);
  check('CG-11 an unrelated build request produces no connector gap', resolveConnectorGap('build a running NIC dashboard') === null);

  console.log(`\nconnector-gap-detection ${passed}/11`);
  if (passed !== 11) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== CONNECTOR-GAP-DETECTION: PASS ===');
}

main();
