// Acceptance fixture: it runs, it can write its scratch directory, it cannot write its own checkout.
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let scratchWritable = false;
let checkoutReadOnly = false;
try { writeFileSync(join(tmpdir(), 'scratch-proof.txt'), 'ok'); scratchWritable = true; } catch { /* denied */ }
try { writeFileSync(new URL('./checkout-write.txt', import.meta.url), 'no'); } catch { checkoutReadOnly = true; }
if (scratchWritable && checkoutReadOnly) {
  console.log('TRIAL_ACCEPT_OK');
} else {
  console.log(`TRIAL_ACCEPT_FAIL scratchWritable=${scratchWritable} checkoutReadOnly=${checkoutReadOnly}`);
  process.exit(1);
}
