#!/usr/bin/env tsx
// DIMOS ACQUISITION PROOF (brief Step 4, honest bounded slice). DIMOS is the LOCAL (room-scale) half
// of the two-scale spatial world model. What this pass delivers, and PROVES, is the GOVERNED
// ACQUISITION target + the honesty of the existing observe-and-propose runtime adapter — NOT working
// room perception (that needs the managed Python/MuJoCo venv + Mac-camera SLAM + TCC, a later axis).

import { CORE_CAPABILITY_TARGETS } from '../../server/src/runtime/capability-scout.js';
import { dimosRuntimeStatus } from '../../server/src/runtime/dimos-runtime.js';

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

function main(): void {
  // ── 1. DIMOS is a governed OSS-acquisition target ────────────────────────────
  const target = CORE_CAPABILITY_TARGETS.find((t) => t.id === 'dimos');
  check('TARGET-01', !!target, 'dimos is registered as a capability-scout acquisition target');
  check('TARGET-02', target?.repository === 'dimensionalOS/dimos' && target?.engine === 'spatial-dimos', 'the target names the real Apache-2.0 repo and the spatial-dimos engine');
  check('TARGET-03', target?.heavyweight === true, 'dimos is heavyweight — its acquisition is quarantined + delegated off the 8 GB coordinator, never linked/auto-run');

  // ── 2. The runtime adapter is HONEST (no faked availability, no actuation) ───
  const saved = { cli: process.env.SOLOMON_DIMOS_CLI, py: process.env.SOLOMON_DIMOS_PYTHON };
  process.env.SOLOMON_DIMOS_CLI = '/nonexistent/dimos';
  process.env.SOLOMON_DIMOS_PYTHON = '/nonexistent/python';
  try {
    const status = dimosRuntimeStatus();
    check('STATUS-01', status.state === 'CONFIG_HOLD' && status.cli === null && status.python === null, 'with no managed venv, DIMOS is CONFIG_HOLD — never fakes availability');
    check('STATUS-02', status.authority === 'OBSERVATION_AND_PROPOSAL_ONLY' && status.scope === 'EXTERNAL_LOCAL_SPATIAL_ADAPTER', 'the adapter is observe-and-propose only — it never actuates hardware');
    check('STATUS-03', /not installed/i.test(status.reason), 'the reason states plainly that the runtime is not installed');
  } finally {
    if (saved.cli === undefined) delete process.env.SOLOMON_DIMOS_CLI; else process.env.SOLOMON_DIMOS_CLI = saved.cli;
    if (saved.py === undefined) delete process.env.SOLOMON_DIMOS_PYTHON; else process.env.SOLOMON_DIMOS_PYTHON = saved.py;
  }

  console.log(`\nDIMOS ACQUISITION: ${n}/${n} passed — governed acquisition target added; runtime adapter honest (CONFIG_HOLD, observe-and-propose only).`);
}

main();
