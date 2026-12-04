#!/usr/bin/env tsx
/**
 * solomon:lan-hosts
 *
 * The owner's terminal view of the Model Router's LAN hosts: probes every configured host now (Ollama
 * /api/tags, OpenAI-compatible /v1/models; bounded, local addresses only) and prints which are verified,
 * the models each offers, latency, and every config entry that was refused with its reason. Read-only.
 *
 * This script does not open sealed storage, so a host configured with auth "sealed-token" is reported as
 * needing the running server to verify it: GET /api/capacity/lan-hosts?verify=1.
 *
 * Run: npm run solomon:lan-hosts
 */
import { lanHostsFilePath, lanOffloadSetting, loadLanHostRegistry, verifyLanHosts } from '../server/src/runtime/inference/lan-hosts.js';

async function main(): Promise<void> {
  const { rejected } = loadLanHostRegistry();
  const statuses = await verifyLanHosts({ token: () => '' });
  console.log(`\nModel Router LAN hosts (config: SOLOMON_LAN_HOSTS and ${lanHostsFilePath()})\n`);
  for (const s of statuses) {
    const state = s.reachable
      ? `VERIFIED in ${s.latencyMs} ms, ${s.models.length} model(s)`
      : s.auth === 'sealed-token' && /token/.test(s.error ?? '')
        ? 'NOT CHECKED here (sealed token; verify through the running server: GET /api/capacity/lan-hosts?verify=1)'
        : `UNREACHABLE: ${s.error ?? 'no answer'}`;
    console.log(`  ${s.role === 'edge' ? 'edge' : 'big '}  ${s.label} [${s.id}, ${s.kind}] ${s.baseUrl}`);
    console.log(`        ${state}`);
    if (s.models.length) console.log(`        models: ${s.models.slice(0, 12).join(', ')}${s.models.length > 12 ? ', …' : ''}`);
  }
  const setting = lanOffloadSetting();
  console.log(`\n  Other computers on my network: ${setting.enabled ? 'ON' : 'OFF'} (${setting.source === 'env' ? 'SOLOMON_LAN_OFFLOAD' : setting.source === 'file' ? 'hosts file' : 'default'})`);
  if (!setting.enabled) console.log('  The option is off: deep work stays on this Mac exactly as before. Turn it on in Settings ▸ Other computers on my network.');
  else if (!statuses.some((s) => s.role === 'big')) console.log('\n  No big host is configured: deep work stays on this Mac exactly as before.');
  for (const r of rejected) console.log(`\n  REFUSED ${r.id} (${r.source}) ${r.baseUrl}: ${r.reason}`);
  console.log('');
}

main().catch((error) => { console.error(error); process.exit(1); });
