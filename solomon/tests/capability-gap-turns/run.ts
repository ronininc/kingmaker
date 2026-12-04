#!/usr/bin/env tsx
// CAPABILITY GAP TURNS — the real conversation turn records the capability need it could not serve.
//
// Live 2026-10-06: "how long is the drive from Phoenix to Tucson" and "what's my battery level" were answered by
// the research lane, and "draft a follow-up text to the owner of Twoo Sweet" by the CRM lane ("I didn't catch a
// CRM action") — none recorded a gap, so the GitHub capability search never had anything to look for. This
// drives the real turn service (hermetic: fetch throws, no model reachable) and proves each such turn records
// ONE gap signal carrying the need key from the closed table — never the words — while an ordinary answered
// question records nothing and an unverified voice (the TV, a stranger) never feeds the loop.
//
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/capability-gap-turns/run.ts

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-cgt-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';
delete process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS;
const networkCalls: string[] = [];
globalThis.fetch = (async (url: unknown) => { networkCalls.push(String(url)); throw new Error('offline capability gap turns'); }) as typeof fetch;

import assert from 'node:assert/strict';

const TOTAL = 5;

async function main(): Promise<void> {
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
  const { initDigitalTwinStorage } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initWorkspaceStreamStorage } = await import('../../server/src/live_workspace/workspace-stream.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { runGovernedConversationTurn } = await import('../../server/src/runtime/governed-conversation-service.js');
  const { GAP_SIGNAL_EVENT } = await import('../../server/src/runtime/capability-gap-trigger.js');
  const cs = await import('../../server/src/runtime/control-surface/contracts.js');
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  createTenant('primary', 'Capability gap turns tenant');
  cs.resetControlSurfaceForTests();
  let passed = 0;
  const pass = (name: string) => { passed += 1; console.log(`PASS ${name}`); };

  const signals = () => getGovernanceStorage().read('cgtSignals', (db) => db.prepare(
    'SELECT payloadJson FROM governed_mutation_events WHERE tenantId = ? AND mutationType = ? ORDER BY sequence ASC',
  ).all('primary', GAP_SIGNAL_EVENT) as Array<{ payloadJson: string }>).map((r) => JSON.parse(r.payloadJson) as { capability: string; needKey: string | null; surface: string | null });
  let n = 0;
  const turn = (transcript: string, mode: 'text' | 'voice' = 'text') => {
    n += 1;
    return runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript, mode, conversationId: `cgt-${n}`, requestId: `cgt-${n}` });
  };

  // ── CGT-01 drive time and battery: answered by the research lane, recorded as needs ──
  const before1 = signals().length;
  const drive = await turn('how long is the drive from Phoenix to Tucson');
  const battery = await turn("what's my battery level");
  const added1 = signals().slice(before1);
  assert.equal(drive.dispatchExecuted, false);
  assert.deepEqual(added1.map((s) => s.needKey), ['driving-directions', 'device-battery'], JSON.stringify(added1));
  assert.deepEqual(added1.map((s) => s.capability), ['need:driving-directions', 'need:device-battery']);
  assert.ok(added1.every((s) => /^conversation-turn\./.test(String(s.surface))));
  assert.doesNotMatch(JSON.stringify(added1), /phoenix|tucson/i, 'the words are never recorded');
  assert.ok(String(battery.responsePlain ?? '').length > 0, 'the turn still answers');
  pass(`CGT-01 "drive from Phoenix to Tucson" (${drive.workflowRoute}) and "battery level" (${battery.workflowRoute}) each record ONE need signal, no words`);

  // ── CGT-02 "draft a follow-up text …": the CRM lane answered without an engine for it → a need ──
  const before2 = signals().length;
  const draft = await turn('draft a follow-up text to the owner of Twoo Sweet about their website');
  const added2 = signals().slice(before2);
  assert.equal(draft.dispatchExecuted, false);
  assert.deepEqual(added2.map((s) => s.needKey), ['message-compose'], `${draft.workflowRoute}: ${JSON.stringify(added2)}`);
  assert.doesNotMatch(JSON.stringify(added2), /twoo|sweet|website/i);
  pass(`CGT-02 "draft a follow-up text to …" (${draft.workflowRoute}) records the message-compose need once`);

  // ── CGT-03 an ordinary question records nothing ──
  const before3 = signals().length;
  await turn("what's the weather in Phoenix");
  await turn('who is the current CEO of Intel');
  assert.equal(signals().length, before3, JSON.stringify(signals().slice(before3)));
  pass('CGT-03 ordinary questions with no missing capability record no gap');

  // ── CGT-04 an unverified voice never feeds the loop ──
  const before4 = signals().length;
  const stranger = { ...cs.nonePrincipal('primary', 'operator', 'owner_mismatch', true), kind: 'unverified_voice' as const };
  await cs.runWithTurnPrincipal(stranger, () => turn('how long is the drive from Phoenix to Tucson', 'voice'));
  assert.equal(signals().length, before4, 'a stranger or the TV records nothing');
  pass('CGT-04 an unverified voice asking the same thing records no gap');

  // ── CGT-05 a turn an engine SERVED is not a gap: the local short draft, and near misses that ask for nothing missing ──
  const before5 = signals().length;
  const drafted = await turn('draft a text to Jared Cook letting him know the site update is ready');
  assert.match(String(drafted.responsePlain ?? ''), /not sent/i, 'the local draft lane wrote it');
  await turn("what's the battery life of the iPhone 17");
  await turn('give me directions to the settings page');
  assert.equal(signals().length, before5, JSON.stringify(signals().slice(before5)));
  pass('CGT-05 a drafted text, a product\'s battery spec and directions to a screen record no gap');

  assert.equal(passed, TOTAL);
  console.log(`\nCAPABILITY GAP TURNS: ${passed}/${TOTAL} passed (network calls attempted and refused: ${networkCalls.length})`);
  process.exit(0);
}

main().catch((error) => {
  console.error('FAIL', error);
  process.exit(1);
});
