import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { personalConsoleRouter } from '../../server/src/routes/personal-console.js';

const REQUIRED = ['PROJECT_TWIN', 'VOICE_RUNTIME', 'MERCHANT_OPS', 'GOOGLE_EVIDENCE', 'CLOVER_DRY_RUN', 'BACK_BURNER', 'CONTROLLED_COMMANDS', 'SCREENSHOT_GALLERY'];

async function main(): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use('/api/personal-console', personalConsoleRouter);
  const server = app.listen(0);
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(`${base}/api/personal-console/runtime-bridge`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    const bridge = body.data;
    assert.equal(bridge.truthBoundaries.readOnlyBridge, true);
    assert.equal(bridge.truthBoundaries.noAutoExecution, true);
    assert.equal(bridge.truthBoundaries.noConnectorWrites, true);
    assert.equal(bridge.truthBoundaries.noControlledValidationReadinessClaim, true);
    const sourceTypes = bridge.sources.map((source: any) => source.sourceType);
    for (const required of REQUIRED) assert.ok(sourceTypes.includes(required), `missing source type ${required}`);
    for (const source of bridge.sources) {
      assert.equal(source.writeEnabled, false, `${source.sourceType} writeEnabled should be false`);
      assert.equal(source.applyEnabled, false, `${source.sourceType} applyEnabled should be false`);
      assert.equal(source.autoExecutionAllowed, false, `${source.sourceType} autoExecutionAllowed should be false`);
      assert.equal(source.rawContentStored, false, `${source.sourceType} rawContentStored should be false`);
      assert.equal(source.rawSecretsStored, false, `${source.sourceType} rawSecretsStored should be false`);
      assert.notEqual(source.summary, '', `${source.sourceType} summary should not be empty`);
      assert.ok(['AVAILABLE', 'PARTIAL', 'UNAVAILABLE', 'CONFIG_HOLD', 'FAILED_CLOSED', 'NOT_REQUESTED', 'REQUESTING'].includes(source.status));
    }
    const screenshot = bridge.sources.find((source: any) => source.sourceType === 'SCREENSHOT_GALLERY');
    assert.ok(screenshot);
    assert.match(screenshot.summary, /manifest|unavailable/i);
    const google = bridge.sources.find((source: any) => source.sourceType === 'GOOGLE_EVIDENCE');
    assert.equal(google.liveRuntimeBacked, false);
    assert.match(google.summary, /does not call live Google connectors|not claim live connector state/i);
    console.log('personal console runtime bridge passed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
