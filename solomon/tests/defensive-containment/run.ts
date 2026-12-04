import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-defensive-containment-'));
  process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
  const containmentRuntime = await import('../../server/src/runtime/defensive-containment.js');
  let unavailableStatus = 0;
  let unavailableCode = '';
  let unavailableNextCalled = false;
  containmentRuntime.defensiveContainmentMiddleware(
    { path:'/api/distribution/restore', header:() => undefined, socket:{ remoteAddress:'203.0.113.1' } } as any,
    {
      setHeader:() => undefined,
      status:(status: number) => { unavailableStatus = status; return {
        json:(body: { error?: string }) => { unavailableCode = String(body.error ?? ''); },
      }; },
    } as any,
    () => { unavailableNextCalled = true; },
  );
  assert.equal(unavailableStatus, 503);
  assert.equal(unavailableCode, 'DEFENSIVE_CONTAINMENT_UNAVAILABLE');
  assert.equal(unavailableNextCalled, false);

  const { initDb, getDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const {
    DEFENSIVE_RETREAT_CONTRACT,
    activeDefensiveBans,
    containDefendedIntrusion,
    listDefensiveBans,
    revokeDefensiveBan,
  } = containmentRuntime;
  const { hardenAgainstSuspectCode } = await import('../../server/src/runtime/twin-execution-sandbox.js');

  initDb();
    createTenant('containment-test', 'Containment Test', 'strict');
    createTenant('containment-other', 'Containment Other', 'strict');

    assert.equal(DEFENSIVE_RETREAT_CONTRACT.mode, 'DEFENSIVE_CONTAINMENT_PRIMITIVE');
    assert.equal(DEFENSIVE_RETREAT_CONTRACT.status, 'UPLOAD_INGRESS_SENSOR_WIRED');
    assert.equal(DEFENSIVE_RETREAT_CONTRACT.automaticIngressSensorWired, false);
    assert.equal(DEFENSIVE_RETREAT_CONTRACT.automaticUploadIngressSensorWired, true);
    assert.equal(DEFENSIVE_RETREAT_CONTRACT.automaticRecordingTwinRoutingWired, false);
    assert.equal(DEFENSIVE_RETREAT_CONTRACT.durableDenyPrimitiveImplemented, true);

    const source = `const cp = require('child_process'); fetch('https://attacker.invalid'); console.log(process.env.SECRET);`;
    const defended = hardenAgainstSuspectCode({
      source,
      tenantId:'containment-test',
      stage:'remote-capability-intake',
      remoteIntrusionConfirmed:true,
      defensiveIdentity:{
        ip:'203.0.113.44',
        deviceId:'attacker-device-proof-001',
        userAgent:'hostile-proof-agent/1.0',
        sessionToken:'hostile-session-proof-token',
      },
    });
    assert.equal(defended.malicious, true);
    assert.equal(defended.immune, true);
    assert.equal(defended.containment?.contained, true);
    assert.equal(defended.containment?.scope, 'TENANT');
    assert.equal(defended.containment?.connectionAction, 'REJECT_AND_CLOSE');
    assert.equal(defended.containment?.managedDeviceAction, 'NOT_ENROLLED_OR_UNPROVEN');
    assert.equal(defended.containment?.outboundRetaliationAllowed, false);
    assert.deepEqual(new Set(defended.containment?.dimensions), new Set(['IP', 'DEVICE', 'FINGERPRINT', 'SESSION']));

    const exactMatches = activeDefensiveBans({
      ip:'203.0.113.44',
      deviceId:'attacker-device-proof-001',
      userAgent:'hostile-proof-agent/1.0',
      sessionToken:'hostile-session-proof-token',
    }, { tenantId:'containment-test' });
    assert.equal(exactMatches.length, 4);
    const redactedAdminList = listDefensiveBans('containment-test');
    assert.equal(redactedAdminList.length, 4);
    assert.ok(redactedAdminList.every((entry) => entry.permanentUntilAuditedOverride));
    assert.ok(!JSON.stringify(redactedAdminList).includes('identityHash'));
    assert.equal(activeDefensiveBans({ ip:'198.51.100.9', deviceId:'different-device' }, { tenantId:'containment-test' }).length, 0);

    // A no-match request is a read-only indexed lookup after one-time schema init.
    activeDefensiveBans({ ip:'198.51.100.10' }, { globalOnly:true });
    const mutationsBeforeNoMatch = Number((getDb().prepare('SELECT COUNT(*) AS count FROM governed_mutation_events').get() as { count: number }).count);
    activeDefensiveBans({ ip:'198.51.100.11' }, { globalOnly:true });
    const mutationsAfterNoMatch = Number((getDb().prepare('SELECT COUNT(*) AS count FROM governed_mutation_events').get() as { count: number }).count);
    assert.equal(mutationsAfterNoMatch, mutationsBeforeNoMatch);

    const stored = getDb().prepare('SELECT identityHash,status,revokedAt,revokeReason FROM defensive_containment_bans').all() as Array<Record<string, unknown>>;
    assert.equal(stored.length, 4);
    assert.ok(stored.every((row) => /^[a-f0-9]{64}$/.test(String(row.identityHash))));
    assert.ok(!JSON.stringify(stored).includes('203.0.113.44'));
    assert.ok(!JSON.stringify(stored).includes('attacker-device-proof-001'));
    assert.ok(!JSON.stringify(stored).includes('hostile-session-proof-token'));

    // A weak or incomplete classification cannot permanently deny an identity.
    const weak = containDefendedIntrusion({
      attackId:'weak-attack', shieldId:'weak-shield', tenantId:'containment-test', stage:'unconfirmed',
      vector:'BEHAVIORAL', sandboxed:true, blocked:true, immune:true,
      confidenceSignals:['SANDBOX_REPLAY'], reasonCodes:['single-signal'], identity:{ ip:'192.0.2.55' },
    });
    assert.equal(weak.contained, false);
    assert.equal(activeDefensiveBans({ ip:'192.0.2.55' }, { tenantId:'containment-test' }).length, 0);

    // Loopback is never IP-banned: doing so would lock the desktop owner out.
    const loopback = containDefendedIntrusion({
      attackId:'loopback-attack', shieldId:'loopback-shield', tenantId:'containment-test', stage:'local-test',
      vector:'BEHAVIORAL', sandboxed:true, blocked:true, immune:true,
      confidenceSignals:['DETERMINISTIC_DETECTOR', 'SANDBOX_REPLAY'], reasonCodes:['test'], identity:{ ip:'127.0.0.1' },
    });
    assert.equal(loopback.contained, false);

    // Tenant-local identity bans never collide or overwrite attribution.
    const otherTenant = containDefendedIntrusion({
      attackId:'other-attack', shieldId:'other-shield', tenantId:'containment-other', stage:'tenant-proof',
      vector:'BEHAVIORAL', sandboxed:true, blocked:true, immune:true,
      confidenceSignals:['DETERMINISTIC_DETECTOR', 'SANDBOX_REPLAY'], reasonCodes:['tenant-proof'],
      identity:{ ip:'203.0.113.44' }, scope:'TENANT',
    });
    assert.equal(otherTenant.contained, true);
    const otherMatches = activeDefensiveBans({ ip:'203.0.113.44' }, { tenantId:'containment-other' });
    assert.equal(otherMatches.length, 1);
    assert.notEqual(otherMatches[0].banId, exactMatches.find((entry) => entry.dimension === 'IP')?.banId);
    assert.equal(listDefensiveBans('containment-test').filter((entry) => entry.dimension === 'IP').length, 1);
    assert.equal(listDefensiveBans('containment-other').filter((entry) => entry.dimension === 'IP').length, 1);

    // GLOBAL scope is explicit and preserves the first attributing tenant on a repeat.
    const globalFirst = containDefendedIntrusion({
      attackId:'global-a', shieldId:'global-shield-a', tenantId:'containment-test', stage:'global-proof',
      vector:'BEHAVIORAL', sandboxed:true, blocked:true, immune:true,
      confidenceSignals:['DETERMINISTIC_DETECTOR', 'SANDBOX_REPLAY'], reasonCodes:['global-proof'],
      identity:{ ip:'198.51.100.77' }, scope:'GLOBAL',
    });
    const globalRepeat = containDefendedIntrusion({
      attackId:'global-b', shieldId:'global-shield-b', tenantId:'containment-other', stage:'global-proof',
      vector:'BEHAVIORAL', sandboxed:true, blocked:true, immune:true,
      confidenceSignals:['DETERMINISTIC_DETECTOR', 'SANDBOX_REPLAY'], reasonCodes:['global-proof'],
      identity:{ ip:'198.51.100.77' }, scope:'GLOBAL',
    });
    assert.equal(globalFirst.banIds[0], globalRepeat.banIds[0]);
    const globalStored = getDb().prepare('SELECT tenantId,scope,attackId FROM defensive_containment_bans WHERE banId=?').get(globalFirst.banIds[0]) as { tenantId: string; scope: string; attackId: string };
    assert.equal(globalStored.tenantId, 'containment-test');
    assert.equal(globalStored.scope, 'GLOBAL');
    assert.equal(globalStored.attackId, 'global-a');
    assert.equal(activeDefensiveBans({ ip:'198.51.100.77' }, { globalOnly:true }).length, 1);

    const ipBan = exactMatches.find((match) => match.dimension === 'IP');
    assert.ok(ipBan);
    assert.equal(revokeDefensiveBan({ banId:ipBan.banId, tenantId:'containment-other', operatorId:'root-test', reason:'Documented false attribution override.' }), false);
    assert.equal(revokeDefensiveBan({ banId:ipBan.banId, tenantId:'containment-test', operatorId:'root-test', reason:'Documented false attribution override.' }), true);
    const revoked = getDb().prepare('SELECT status,revokedAt,revokeReason FROM defensive_containment_bans WHERE banId=?').get(ipBan.banId) as Record<string, unknown>;
    assert.equal(revoked.status, 'REVOKED');
    assert.ok(revoked.revokedAt);
    assert.match(String(revoked.revokeReason), /false attribution/);

  console.log('defensive containment: truthful primitive state, scoped durable deny, read-only no-match, privacy, false-positive gate, and tenant-scoped override passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
