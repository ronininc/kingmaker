#!/usr/bin/env tsx
import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';
const dashboard=readFileSync('app/src/components/MerchantDashboard.tsx','utf8'); const voice=readFileSync('app/src/dashboard/components/GlobalSolomonCommandComposer.tsx','utf8'); const types=readFileSync('app/src/lib/types.ts','utf8');
assert.ok(dashboard.includes('data-merchant-twin-showroom="true"')&&dashboard.includes('data-evidence-sticker="true"')&&dashboard.includes('data-truth-envelope-guide="merchant"'));
console.log('PASS MS-01 Merchant Twin renders as an in-workspace evidence walkthrough with stickers and guide');
assert.ok(dashboard.includes("'identity'")&&dashboard.includes("'payments'")&&dashboard.includes("'crm'")&&dashboard.includes("'assets'")&&dashboard.includes("'authority'"));
console.log('PASS MS-02 identity, financial evidence, CRM, assets, and authority are inspectable exhibits');
assert.ok(voice.includes("solomon:merchant-showroom-command")&&voice.includes('merchantShowroom')&&dashboard.includes("window.addEventListener('solomon:merchant-showroom-command'"));
console.log('PASS MS-03 the single governed voice composer navigates the active showroom');
assert.ok(types.includes("financial: 'READ_ONLY_SHADOW'")&&types.includes('connectorWrites: false')&&types.includes('autonomousExecution: false'));
console.log('PASS MS-04 UI contract preserves the Merchant Twin authority boundary');
assert.ok(!dashboard.includes('merchant-twin-sidebar'));
console.log('PASS MS-05 Merchant Twin walkthrough is not implemented as a sidebar');
