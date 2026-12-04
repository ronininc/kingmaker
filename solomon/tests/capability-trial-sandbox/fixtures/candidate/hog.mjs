// Memory fixture: grows resident memory in 16 MB steps well past a small budget, then holds it.
// Random bytes, so the OS memory compressor cannot shrink what is resident.
import { randomFillSync } from 'node:crypto';

const held = [];
const step = () => {
  if (held.length < 24) {
    held.push(randomFillSync(Buffer.allocUnsafe(16 * 1024 * 1024)));
    setTimeout(step, 40);
  } else {
    setTimeout(() => console.log(`HOG_HELD ${held.length * 16} MB`), 2000);
  }
};
step();
