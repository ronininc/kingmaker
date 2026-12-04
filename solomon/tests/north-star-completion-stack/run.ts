import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { northStarCompletionRouter } from '../../server/src/routes/north-star-completion.js';

const lanes = ['SOLOMON_OS_SHELL', 'PERSONAL_DECISION_CONSOLE', 'DECISION_TWIN_EVIDENCE', 'HERMES_VOICE_REVIEW', 'CODEGEN_APP_CREATION', 'CONTROLLED_COMMANDS', 'PROJECT_TWIN_BACK_BURNER', 'CONNECTOR_READINESS', 'RELEASE_DEMO_PACKET'];

async function get(base: string, path: string): Promise<any> {
  const response = await fetch(`${base}${path}`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  return body.data;
}

async function main(): Promise<void> {
  const app = express();
  app.use('/api/north-star-completion', northStarCompletionRouter);
  const server = app.listen(0);
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const stack = await get(base, '/api/north-star-completion/stack');
    for (const lane of lanes) assert.ok(stack.lanes.some((entry: any) => entry.laneId === lane), `missing lane ${lane}`);
    for (const lane of stack.lanes) { assert.equal(lane.publicReleaseReady, false); assert.equal(lane.controlledValidationReady, false); }
    assert.equal(stack.codegenPipeline.autoCommitAllowed, false);
    assert.equal(stack.codegenPipeline.autoPushAllowed, false);
    assert.equal(stack.codegenPipeline.shellAutoRunAllowed, false);
    assert.equal(stack.hermesReview.transcriptReviewRequired, true);
    assert.equal(stack.hermesReview.transcriptEditable, true);
    assert.equal(stack.hermesReview.autoExecutionAllowed, false);
    for (const command of stack.controlledCommandProposals) assert.equal(command.executionAllowed, false);
    const attachment = stack.decisionTwinPacket.attachments[0];
    assert.equal(attachment.fabricatedState, false);
    assert.equal(attachment.evidencePacketId, undefined);
    assert.match(stack.releaseGates.join('\n'), /PRIMARY_CONSTANT_AUDIT_BLOCKED unsafeCount: 5/);
    assert.match(stack.releaseGates.join('\n'), /DATA_LEAKAGE_PROOF_BLOCKED/);
    const demo = await get(base, '/api/north-star-completion/demo-packet');
    for (const step of ['Mission Center', 'Personal Decision Console', 'Runtime Bridge', 'Decision Twin attachments', 'Hermes transcript review', 'CodeGen app pipeline', 'Controlled command proposal', 'Release gates']) assert.ok(demo.demoPath.includes(step));
    assert.equal(demo.autoExecutionAllowed, false);
    assert.equal(demo.sendSMS, false);
    assert.equal(demo.sendGmail, false);
    const gates = await get(base, '/api/north-star-completion/release-gates');
    assert.equal(gates.publicReleaseReady, false);
    assert.equal(gates.controlledValidationReady, false);
    console.log('north star completion stack passed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
