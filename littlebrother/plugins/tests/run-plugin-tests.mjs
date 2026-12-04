/**
 * plugins/tests/run-plugin-tests.mjs
 *
 * Acceptance tests for the Little Brother plugin registry + dispatch
 * gate. Zero network, zero execution: the gate authorizes or refuses;
 * nothing here (or in the gate) runs a tool.
 *
 * Run: node plugins/tests/run-plugin-tests.mjs
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPluginGate, loadPluginRegistry } from '../lib/plugin-gate.mjs';

let passed = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name} ${extra}`);
  }
}

// ---------- registry shape ----------
console.log('registry:');
const { manifest, plugins } = loadPluginRegistry();
check('registry holds exactly five plugins', plugins.size === 5, `got ${plugins.size}`);
check(
  'manifest names the same five',
  manifest.plugins.length === 5 &&
    manifest.plugins.every((p) => plugins.has(p.id))
);
for (const [id, d] of plugins) {
  check(`${id}: kind is 'plugin' (never core)`, d.kind === 'plugin');
  check(`${id}: pluginOf littlebrother`, d.pluginOf === 'littlebrother');
  check(`${id}: license recorded`, typeof d.license === 'string' && d.license.length > 0);
  check(
    `${id}: license posture recorded`,
    !!d.licensePosture && typeof d.licensePosture.distribution === 'string'
  );
  check(
    `${id}: vetting verdict on file`,
    !!d.vetting && typeof d.vetting.verdict === 'string' && d.vetting.verdict.startsWith('ADOPT')
  );
  check(
    `${id}: buff list non-empty`,
    Array.isArray(d.governedSurface?.buffs) && d.governedSurface.buffs.length >= 5
  );
  check(`${id}: tap-gated`, d.dispatch?.tapGated === true);
  check(`${id}: dispatch requires signed manifest`, d.dispatch?.requiresSignedManifest === true);
  check(
    `${id}: program-lane estate refusal is by construction`,
    typeof d.dispatch?.estateInProgramLane === 'string' &&
      d.dispatch.estateInProgramLane.includes('by construction')
  );
}
check(
  'copyleft plugins are never vendored (shannon/sliver/adaptixc2)',
  ['lb-plugin-shannon', 'lb-plugin-sliver', 'lb-plugin-adaptixc2'].every((id) =>
    plugins.get(id).licensePosture.distribution.includes('NEVER vendored')
  )
);

// ---------- gate behavior ----------
console.log('gate:');
const dir = mkdtempSync(join(tmpdir(), 'lb-plugin-gate-'));
const auditPath = join(dir, 'audit.jsonl');

const ESTATE = new Set(['ronininc.org', 'www.ronininc.org']);
const estateMatcher = (t) => ESTATE.has(t);
const manifestVerifier = (m) => m.signature === 'armor-signed';
const tapVerifier = (t) => t === 'founder-tap';

const validManifest = {
  scopeHash: 'scope-abc',
  targets: ['client.example.com', 'ronininc.org'],
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  budget: { maxTurns: 50, maxCostUsd: 25, wallClockMinutes: 60 },
  signature: 'armor-signed',
};

let gateSeq = 0;
function freshGate(overrides = {}) {
  // One audit file per gate instance: the hash-chained log is
  // single-writer by design (a second opener detects interleave as a
  // sequence break), and production runs exactly one gate per host.
  return createPluginGate({
    auditPath: join(dir, `audit-${gateSeq++}.jsonl`),
    manifestVerifier,
    estateMatcher,
    tapVerifier,
    ...overrides,
  });
}

const gate = freshGate();

// kill switch outranks everything
const gKill = freshGate({ killSwitch: () => true });
const rKill = gKill.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'owner',
  target: 'client.example.com',
  manifest: validManifest,
  tapToken: 'founder-tap',
});
check('kill switch refuses', !rKill.authorized && rKill.reason === 'kill_switch_engaged');

const rUnknown = gate.requestDispatch({
  pluginId: 'lb-plugin-nope',
  lane: 'owner',
  target: 'client.example.com',
  manifest: validManifest,
  tapToken: 'founder-tap',
});
check('unregistered plugin refused', !rUnknown.authorized && rUnknown.reason === 'plugin_not_registered');

// THE self-targeting block: program lane + estate target refuses BEFORE
// scope authorization — proven by handing it a manifest whose signature
// would FAIL: the estate refusal must still be the one that fires.
const rEstateProgram = gate.requestDispatch({
  pluginId: 'lb-plugin-caldera',
  lane: 'program',
  target: 'ronininc.org',
  manifest: { ...validManifest, signature: 'forged' },
  tapToken: 'founder-tap',
});
check(
  'program lane: estate target refused above scope authorization',
  !rEstateProgram.authorized && rEstateProgram.reason === 'estate_target_refused_program_lane',
  `got ${rEstateProgram.reason}`
);

const gNoMatcher = freshGate({ estateMatcher: undefined });
const rNoMatcher = gNoMatcher.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'program',
  target: 'client.example.com',
  manifest: validManifest,
  tapToken: 'founder-tap',
});
check(
  'program lane without estate matcher fails closed',
  !rNoMatcher.authorized && rNoMatcher.reason === 'estate_matcher_absent_fail_closed'
);

const rNoManifest = gate.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'owner',
  target: 'client.example.com',
  tapToken: 'founder-tap',
});
check('no manifest refused', !rNoManifest.authorized && rNoManifest.reason === 'signed_manifest_required');

const gNoVerifier = freshGate({ manifestVerifier: undefined });
const rNoVerifier = gNoVerifier.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'owner',
  target: 'client.example.com',
  manifest: validManifest,
  tapToken: 'founder-tap',
});
check(
  'absent manifest verifier fails closed',
  !rNoVerifier.authorized && rNoVerifier.reason === 'manifest_verifier_absent_fail_closed'
);

const rBadSig = gate.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'owner',
  target: 'client.example.com',
  manifest: { ...validManifest, signature: 'forged' },
  tapToken: 'founder-tap',
});
check('bad signature refused', !rBadSig.authorized && rBadSig.reason === 'manifest_signature_invalid');

const rExpired = gate.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'owner',
  target: 'client.example.com',
  manifest: { ...validManifest, expiresAt: new Date(Date.now() - 1000).toISOString() },
  tapToken: 'founder-tap',
});
check('expired manifest refused', !rExpired.authorized && rExpired.reason === 'manifest_expired');

// Regression (pen test F9): an unparseable expiresAt parses to NaN, and
// NaN <= now is false — garbage expiry must fail closed like a missing one,
// never read as never-expiring.
const rGarbageExpiry = gate.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'owner',
  target: 'client.example.com',
  manifest: { ...validManifest, expiresAt: 'never-expires' },
  tapToken: 'founder-tap',
});
check(
  'unparseable expiresAt refused (fail closed)',
  !rGarbageExpiry.authorized && rGarbageExpiry.reason === 'manifest_expired',
  `got authorized=${rGarbageExpiry.authorized} reason=${rGarbageExpiry.reason}`
);

const rInvalidExpiry = gate.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'owner',
  target: 'client.example.com',
  manifest: { ...validManifest, expiresAt: '9999-99-99T99:99:99Z' },
  tapToken: 'founder-tap',
});
check(
  'invalid calendar expiresAt refused (fail closed)',
  !rInvalidExpiry.authorized && rInvalidExpiry.reason === 'manifest_expired',
  `got authorized=${rInvalidExpiry.authorized} reason=${rInvalidExpiry.reason}`
);

const rOffManifest = gate.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'owner',
  target: 'adjacent.example.com',
  manifest: validManifest,
  tapToken: 'founder-tap',
});
check(
  'target not named on manifest refused (nothing adjacent)',
  !rOffManifest.authorized && rOffManifest.reason === 'target_not_on_manifest'
);

const rNoTap = gate.requestDispatch({
  pluginId: 'lb-plugin-shannon',
  lane: 'owner',
  target: 'client.example.com',
  manifest: validManifest,
});
check('missing founder tap refused', !rNoTap.authorized && rNoTap.reason === 'founder_tap_required');

const rBadTap = gate.requestDispatch({
  pluginId: 'lb-plugin-shannon',
  lane: 'owner',
  target: 'client.example.com',
  manifest: validManifest,
  tapToken: 'someone-elses-token',
});
check('invalid founder tap refused', !rBadTap.authorized && rBadTap.reason === 'founder_tap_required');

// success paths: authorized, never dispatched
const rOk = gate.requestDispatch({
  pluginId: 'lb-plugin-strix',
  lane: 'program',
  target: 'client.example.com',
  manifest: validManifest,
  tapToken: 'founder-tap',
});
check(
  'valid program-lane dispatch authorized',
  rOk.authorized === true && rOk.seam === 'shannon_restricted_lane',
  JSON.stringify(rOk)
);
check('authorization is not execution (dispatched: false)', rOk.dispatched === false);

const rOwnerEstate = gate.requestDispatch({
  pluginId: 'lb-plugin-caldera',
  lane: 'owner',
  target: 'ronininc.org',
  manifest: validManifest,
  tapToken: 'founder-tap',
});
check(
  'owner lane: estate target permitted under signed scope, stamped estate:true',
  rOwnerEstate.authorized === true && rOwnerEstate.estate === true,
  JSON.stringify(rOwnerEstate)
);

for (const id of plugins.keys()) {
  const r = gate.requestDispatch({
    pluginId: id,
    lane: 'program',
    target: 'client.example.com',
    manifest: validManifest,
    tapToken: 'founder-tap',
  });
  check(`${id}: authorizes through the one gate`, r.authorized === true && r.dispatched === false);
}

// audit: every verdict recorded, chain intact
const v = gate.verifyAudit();
check('audit chain verifies', v.ok === true, JSON.stringify(v));
check(
  'refusals and authorizations are both on the chain',
  gate.audit.entries.some((e) => e.action === 'dispatch_refused') &&
    gate.audit.entries.some((e) => e.action === 'dispatch_authorized')
);

rmSync(dir, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log(`failures: ${failures.join('; ')}`);
  process.exit(1);
}
