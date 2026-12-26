import assert from 'node:assert/strict';
import test from 'node:test';
import {
  governanceBackendEnv, governancePlan, kingmakerListenPorts, resolveGovernanceMode,
  KINGMAKER_COMPANION_PORT, KINGMAKER_STANDALONE_ENGINE_PORT, SOLOMON_GOVERNANCE_PORT,
} from '../lib/governance-mode.mjs';
import { ksChannelEnabled, ksListenPlan } from '../lib/governed-ks-channel.mjs';
import { ghostBackendEnv } from '../lib/profile.mjs';
import { resolvePaths } from '../lib/paths.mjs';

test('commercial mode is the default and talks to Solomon governance', () => {
  assert.equal(resolveGovernanceMode({ env: {} }), 'commercial');
  const plan = governancePlan({ env: {}, enginePort: 3413 });
  assert.equal(plan.commercial, true);
  assert.equal(plan.solomonGates, true);
  assert.equal(plan.callSolomon, true);
  assert.equal(plan.solomonUrl, 'http://127.0.0.1:3001');
  assert.equal(plan.ports.engine, 3413);
  assert.equal(plan.ports.companion, KINGMAKER_COMPANION_PORT);
  assert.equal(plan.ports.solomonGovernance, SOLOMON_GOVERNANCE_PORT);
  assert.equal(plan.independent, true);
});

test('personal and obliterated modes bypass Solomon gates and keep Kingmaker ports', () => {
  for (const mode of ['personal', 'obliterated']) {
    const env = { KINGMAKER_GOVERNANCE_MODE: mode, KINGMAKER_PORT: '3413' };
    const plan = governancePlan({ env, enginePort: 3413 });
    assert.equal(plan.mode, mode);
    assert.equal(plan.personal, true);
    assert.equal(plan.solomonGates, false);
    assert.equal(plan.callSolomon, false);
    assert.equal(plan.solomonUrl, null);
    assert.equal(plan.ports.engine, KINGMAKER_STANDALONE_ENGINE_PORT);
    assert.equal(plan.ports.companion, 3091);
    const backend = governanceBackendEnv({ env, enginePort: 3413 });
    assert.equal(backend.KINGMAKER_SOLOMON_GATES, '0');
    assert.equal(backend.SOLOMON_KS_CHANNEL_ENABLED, '0');
    assert.equal(ksChannelEnabled({ ...env, KINGMAKER_KS_CHANNEL_ENABLED: '1', KINGMAKER_KS_JOIN_TOKEN: 't'.repeat(32) }), false);
    assert.equal(ksListenPlan({ ...env, KINGMAKER_KS_CHANNEL_ENABLED: '1', KINGMAKER_KS_JOIN_TOKEN: 't'.repeat(32), SOLOMON_PORT: '3413' }).mode, 'off');
  }
});

test('Kingmaker listen ports stay independent of Solomon even in commercial mode', () => {
  const ports = kingmakerListenPorts({ env: { KINGMAKER_PORT: '3413' } });
  assert.equal(ports.engine, 3413);
  assert.equal(ports.companion, 3091);
  assert.notEqual(ports.engine, ports.solomonGovernance);
});

test('commercial KS channel still enables when personal mode is off', () => {
  const TOKEN = 'a'.repeat(32);
  assert.equal(ksChannelEnabled({ KINGMAKER_GOVERNANCE_MODE: 'commercial', KINGMAKER_KS_CHANNEL_ENABLED: '1' }), true);
  assert.equal(ksListenPlan({ KINGMAKER_KS_CHANNEL_ENABLED: '1', KINGMAKER_KS_JOIN_TOKEN: TOKEN, SOLOMON_PORT: '3413' }).mode, 'attach');
});

test('backend env records the governance mode without requiring Solomon to be up', () => {
  const paths = resolvePaths({ SOL_GHOST_HOME: '/tmp/km-gov' }, '/Users/owner', { exists: () => false });
  const secrets = { nonce: 'a'.repeat(64), voiceKey: 'b'.repeat(64) };
  const commercial = ghostBackendEnv({ env: { PATH: '/usr/bin', KINGMAKER_GOVERNANCE_MODE: 'commercial' }, paths, port: 3413, secrets, ghostBin: null });
  assert.equal(commercial.KINGMAKER_GOVERNANCE_MODE, 'commercial');
  assert.equal(commercial.KINGMAKER_ENGINE_PORT, '3413');
  assert.equal(commercial.KINGMAKER_COMPANION_PORT, '3091');
  assert.equal(commercial.SOLOMON_PORT, '3413');
  const personal = ghostBackendEnv({ env: { PATH: '/usr/bin', KINGMAKER_GOVERNANCE_MODE: 'personal' }, paths, port: 3413, secrets, ghostBin: null });
  assert.equal(personal.KINGMAKER_GOVERNANCE_MODE, 'personal');
  assert.equal(personal.KINGMAKER_SOLOMON_GATES, '0');
  assert.equal(personal.SOLOMON_PORT, '3413');
});
