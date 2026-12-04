// Proof that the RSS-ceiling backpressure is now WIRED into the live entry point (acquireHeavySlot),
// not just a latent pure function. A box whose live RSS has climbed to within the reserve of its RAM
// ceiling sheds a NEW heavy job before enqueuing; a box with headroom (or a roomy ceiling) admits.
// Deterministic: the live-RSS reader is injected, so no real memory pressure is needed.
import { createResultsHarness } from '../meta-governance/setup.js';
import {
  acquireHeavySlot,
  HeavySlotBackpressureError,
  heavySlotBackpressureDecision,
  resolveHeavySlotRssCeilingMb,
  __resetHeavySlotManager,
  __setHeavySlotRssReaderForTests,
} from '../../server/src/runtime/heavy-slot-manager.js';

const h = createResultsHarness('HEAVY SLOT RSS BACKPRESSURE (live wiring)');
h.start();

async function acquireOutcome(opts: { rssCeilingMb?: number }): Promise<{ granted: boolean; err: unknown }> {
  try {
    const release = await acquireHeavySlot('render', opts);
    release(); // resolved value IS the release function
    return { granted: true, err: null };
  } catch (err) {
    return { granted: false, err };
  }
}

async function main(): Promise<void> {
  // RSS-01 live RSS within the reserve of the ceiling → a NEW acquire is SHED (reason rss-near-ceiling).
  __resetHeavySlotManager();
  __setHeavySlotRssReaderForTests(() => 7000); // headroom 8192-7000 = 1192 <= default reserve 1536
  const shed = await acquireOutcome({ rssCeilingMb: 8192 });
  h.check('RSS-01 RSS within reserve of ceiling → shed',
    !shed.granted && shed.err instanceof HeavySlotBackpressureError && (shed.err as HeavySlotBackpressureError).reason === 'rss-near-ceiling',
    shed.err instanceof Error ? shed.err.message : String(shed.err));

  // RSS-02 real headroom → admitted (grants + releases cleanly).
  __resetHeavySlotManager();
  __setHeavySlotRssReaderForTests(() => 3000); // headroom 5192 > reserve
  const ok = await acquireOutcome({ rssCeilingMb: 8192 });
  h.check('RSS-02 RSS with headroom → admitted', ok.granted, ok.err ? String(ok.err) : '');

  // RSS-03 a roomy box (high ceiling) never sheds at the SAME live RSS — adaptivity.
  __resetHeavySlotManager();
  __setHeavySlotRssReaderForTests(() => 7000);
  const roomy = await acquireOutcome({ rssCeilingMb: 65536 });
  h.check('RSS-03 roomy box (high ceiling) never sheds at the same RSS', roomy.granted, roomy.err ? String(roomy.err) : '');

  // RSS-04 ceiling 0 disables the RSS check entirely (queue-depth shedding is unaffected).
  __resetHeavySlotManager();
  __setHeavySlotRssReaderForTests(() => 999999);
  const disabled = await acquireOutcome({ rssCeilingMb: 0 });
  h.check('RSS-04 ceiling 0 disables the RSS shed', disabled.granted, disabled.err ? String(disabled.err) : '');

  // RSS-05/06 the pure decision the wiring calls.
  h.check('RSS-05 decision: near ceiling sheds', heavySlotBackpressureDecision({ rssMb: 7000, ceilingMb: 8192, queueDepth: 0 }).shed === true, '');
  h.check('RSS-06 decision: headroom admits', heavySlotBackpressureDecision({ rssMb: 3000, ceilingMb: 8192, queueDepth: 0 }).shed === false, '');

  // RSS-07 the default ceiling is adaptive — the box's own RAM (positive).
  h.check('RSS-07 default ceiling is the box RAM (positive)', resolveHeavySlotRssCeilingMb({}) > 0, `ceiling=${resolveHeavySlotRssCeilingMb({})}MB`);

  __setHeavySlotRssReaderForTests(null);
  __resetHeavySlotManager();
  h.finish();
}

void main();
