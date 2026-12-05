import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { connectArmor } from './armor-connection.mjs';
import { inspectMeshSource } from './mesh-sentinel.mjs';
import { fleetTransport } from './fleet-transport.mjs';
import { installationId } from './sharing.mjs';
import { newInstallationId } from '../vendor/fleet/fleet-packet.mjs';
import { twinEgressReport } from './twin-absorption.mjs';

/** Scan the portable report's outbound bytes. This does not certify a repo or publish anything. */
export async function acceptTwinEgressReport({ id, state }) {
  const report = await twinEgressReport(id, state);
  const payload = Buffer.from(JSON.stringify(report), 'utf8');
  const reportSha256 = createHash('sha256').update(payload).digest('hex');
  const partition = join(state, 'fleet', 'twin-egress');
  const evidence = [];
  const armor = connectArmor();
  const accepted = await inspectMeshSource({ payload, scanner: armor.modules['scan.mjs'].scanSourceText,
    quarantine: join(partition, 'quarantine'), record: event => evidence.push(event) });
  const acceptance = { schema: 'kingmaker.twin-egress-acceptance/1', accepted: Boolean(accepted),
    reportSha256, report, scannerVersion: armor.info.version, evidence };
  await mkdir(partition, { recursive: true, mode: 0o700 });
  const file = join(partition, reportSha256 + '.json');
  await writeFile(file, JSON.stringify(acceptance, null, 2) + '\n', { mode: 0o600 });
  return { ...acceptance, file };
}

export async function cmdTwinRetention({ ids, state, readback = false }) {
  const transport = fleetTransport({ state });
  if (!transport.retainTwins || !transport.readTwins) throw Error('FLEET_TWIN_TRANSPORT_NOT_CONFIGURED');
  const install = installationId(state, newInstallationId);
  if (readback) {
    console.log(JSON.stringify(await transport.readTwins(install)));
    return 0;
  }
  const reports = [];
  for (const id of ids) {
    const accepted = await acceptTwinEgressReport({ id, state });
    if (!accepted.accepted) throw Error('TWIN_LOCAL_EGRESS_HELD: ' + id);
    reports.push(accepted.report);
  }
  await transport.retainTwins(install, reports);
  console.log(JSON.stringify(await transport.readTwins(install)));
  return 0;
}
