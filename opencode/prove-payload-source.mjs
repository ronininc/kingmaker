// prove-payload-source.mjs — prove, with the shipped engine's own Brain Library
// machinery, both halves of the item-7 diagnosis:
//   A) with an EMPTY tool payload store, `tool:opencode@macos-arm64` is not a
//      source at all and download() throws the exact reported error:
//      brain-library-access: unknown library item "tool:opencode@macos-arm64"
//   B) with the staged payload in the store (stage-payload-into-store.sh), the
//      same call succeeds and the assembled archive matches the catalog pin.
// Usage: node prove-payload-source.mjs <engineDir> <storeDir>
import { createHash } from 'node:crypto';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [engineDir, storeDir] = process.argv.slice(2);
if (!engineDir || !storeDir) { console.error('usage: node prove-payload-source.mjs <engineDir> <storeDir>'); process.exit(2); }
const access = await import(join(engineDir, 'lib', 'brain-library-access.mjs'));
const catalogDir = join(engineDir, 'catalog') + '/';
const PIN = '83fdcb03dd0a310db4e8a3b2547514c1859cbb3a230fbc6a368759fd66f3fe75';

async function attempt(label, toolPayloadDir) {
  const sources = await access.buildCatalogSources({ catalogDir, toolPayloadDir });
  const ids = [...sources.keys()].filter((k) => k.startsWith('tool:'));
  console.log(`${label}: tool sources registered: ${ids.length ? ids.join(', ') : '(none)'}`);
  const scratch = await mkdtemp(join(tmpdir(), 'km452-oc-proof-'));
  const lib = access.createBrainLibraryAccess({ sources, storeDir: join(scratch, 'store'), cacheDir: join(scratch, 'cache'), stateDir: scratch });
  try {
    const receipt = await lib.download('tool:opencode@macos-arm64');
    const bytes = await readFile(receipt.path);
    const sha = createHash('sha256').update(bytes).digest('hex');
    console.log(`${label}: download OK — ${receipt.bytes} bytes at ${receipt.path}`);
    console.log(`${label}: assembled sha256 ${sha} == catalog pin ${PIN}: ${sha === PIN}`);
    return sha === PIN;
  } catch (e) {
    console.log(`${label}: download threw: ${e.message}`);
    return false;
  }
}

const emptyDir = await mkdtemp(join(tmpdir(), 'km452-oc-empty-'));
const a = await attempt('A empty store (fresh install)', emptyDir);
const b = await attempt('B staged store (this fix)', storeDir);
console.log(`VERDICT: empty-store reproduces the defect: ${a === false} | staged store pulls + hash-verifies: ${b}`);
process.exit(a === false && b ? 0 : 1);
