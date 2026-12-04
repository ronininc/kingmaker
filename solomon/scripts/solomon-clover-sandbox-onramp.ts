#!/usr/bin/env tsx
// THE OPERATOR RUNS THIS. Solomon (the building agent) never does — this fires a
// REAL external write, so it is the operator's trigger with the operator's own
// sandbox credential, which Solomon never sees.
//
//   1) Create a Clover SANDBOX merchant + token at https://sandbox.dev.clover.com
//      and add at least one menu item with a price.
//   2) Export your sandbox credential (this process reads it from the env; the
//      token is never logged or echoed):
//        export SOLOMON_CLOVER_SANDBOX='{"token":"…","merchantId":"…","environment":"sandbox"}'
//   3) Dry run first (prints what it WOULD do, sends nothing):
//        npm run onramp:clover:sandbox
//   4) Fire the one reversible write when you are ready:
//        export SOLOMON_CLOVER_SANDBOX_CONFIRM=FIRE_SANDBOX_WRITE
//        npm run onramp:clover:sandbox
//
// It reads the sandbox menu, nudges ONE item's price by +1¢ through every real gate
// (governed write lane, snapshot drift check, separation of duties, live preflight),
// verifies it landed, then reverts it to the exact original — a net-zero round-trip.
// A production credential, an unrecognized host, or a missing confirm all REFUSE
// without touching Clover.

import { runCloverSandboxOnramp } from '../server/src/runtime/clover-sandbox-onramp.js';

function line(label: string, value: unknown) {
  if (value === undefined || value === null) return;
  console.log(`  ${label.padEnd(16)} ${value}`);
}

async function main() {
  console.log('\nClover sandbox write on-ramp');
  console.log('────────────────────────────');
  const result = await runCloverSandboxOnramp();

  for (const step of result.steps) {
    console.log(`  • ${step.step.padEnd(20)} [${step.state}] ${step.detail}`);
  }
  console.log('');

  if (result.refused) {
    console.log(`REFUSED / DRY RUN — nothing was sent to Clover.`);
    line('reason', result.reason);
    // A refusal is the safe, expected outcome for a dry run or a misconfig — exit 0.
    process.exit(0);
  }

  line('environment', result.environment);
  line('item', `${result.itemLabel} (${result.itemId})`);
  line('original', result.originalCents !== undefined ? `${result.originalCents}¢` : undefined);
  line('marker', result.markerCents !== undefined ? `${result.markerCents}¢` : undefined);
  line('verified', result.verifiedCents !== undefined ? `${result.verifiedCents}¢` : undefined);
  line('reverted', result.revertedCents !== undefined ? `${result.revertedCents}¢` : undefined);
  line('net change', result.netChangeCents !== undefined ? `${result.netChangeCents}¢` : undefined);
  console.log('');

  if (result.ok) {
    console.log('✅ FIRST REAL CLOVER WRITE LANDED AND REVERTED — net-zero. The governed write lane works end-to-end against a real Clover endpoint.');
    process.exit(0);
  }
  console.log('❌ The round-trip did not complete cleanly. Nothing should be left changed, but verify in the Clover sandbox dashboard.');
  line('reason', result.reason);
  process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
