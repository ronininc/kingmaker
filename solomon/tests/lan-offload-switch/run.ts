#!/usr/bin/env tsx
/**
 * OTHER COMPUTERS ON MY NETWORK — the operator's switch for the LAN model router
 *
 * Using other machines is an option, off until the operator turns it on. A fake big host on 127.0.0.1 counts
 * every request it gets, so "off" is proven by silence, not by a flag.
 *
 *   LOS-01  default: no env, no file → OFF; a configured big host is listed for Settings but not in use,
 *           lanPlacementEngaged() is false
 *   LOS-02  OFF: a deep task and a verify send NOTHING to the big host; the deep task is refused, not placed
 *   LOS-03  turning it on writes { enabled: true } to the hosts file (0600) and the big host is in use
 *   LOS-04  SOLOMON_LAN_OFFLOAD=off|on wins over the file either way, and says where it came from
 *   LOS-05  hosts from Settings: a public address and an edge entry are refused with a reason; a local host is
 *           saved, the same id replaces it, the switch survives the edit, remove takes it out
 *   LOS-06  an unreadable hosts file is never overwritten: the edit is refused and the bytes are unchanged
 *   LOS-07  route: GET shows the switch and configured hosts; PUT needs a boolean; POST refuses a public host;
 *           DELETE of an unknown id is 404; index.ts mounts it behind an operator session
 *   LOS-08  no host token appears in the status or the route body
 *
 * Run: npm run test:lan-offload-switch
 */
import http from 'node:http';
import { readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

const harness = createResultsHarness('OTHER COMPUTERS ON MY NETWORK — OPERATOR SWITCH');
const check = harness.check;

let bigHits = 0;
const bigServer = http.createServer((req, res) => {
  bigHits += 1;
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3:14b', size: 9e9 }] }));
  return res.end(JSON.stringify({ model: 'qwen3:14b', response: 'deep answer', done: true }));
});
const listen = (s: http.Server): Promise<string> => new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

async function main(): Promise<void> {
  harness.start();
  const runtimeRoot = initMetaGovernanceTestRuntime('solomon-lan-offload-switch-');
  process.env.NODE_ENV = 'test';
  const bigUrl = await listen(bigServer);
  const file = join(runtimeRoot, 'models', 'lan-hosts.json');
  process.env.SOLOMON_LAN_HOSTS_FILE = file;
  process.env.SOLOMON_LAN_STATUS_TTL_MS = '0';
  delete process.env.SOLOMON_LAN_OFFLOAD;
  const BIG = { id: 'tower', label: 'Home tower', baseUrl: bigUrl, kind: 'ollama', role: 'big', memoryGb: 64 };
  process.env.SOLOMON_LAN_HOSTS = JSON.stringify([BIG]);
  await bootstrapMetaGovernanceStorage();

  const hosts = await import('../../server/src/runtime/inference/lan-hosts.js');
  const router = await import('../../server/src/runtime/inference/lan-model-router.js');
  const { default: express } = await import('../../server/node_modules/express/index.js') as any;
  const { lanOffloadRouter } = await import('../../server/src/routes/lan-offload.js');

  try {
    // ── LOS-01 default off ────────────────────────────────────────────────────────────────────────────
    {
      const setting = hosts.lanOffloadSetting();
      const inUse = hosts.loadLanHostRegistry().hosts;
      const listed = hosts.loadLanHostRegistry(process.env, { includeSwitchedOff: true }).hosts;
      const status = await router.readLanRouterStatus();
      check('LOS-01 default: OFF (source default); the tower is listed for Settings but not in use; nothing engaged',
        !setting.enabled && setting.source === 'default'
          && inUse.length === 1 && inUse[0]!.role === 'edge'
          && listed.some((h) => h.id === 'tower')
          && !hosts.lanPlacementEngaged()
          && status.enabled === false && status.engaged === false && status.configuredHosts.some((h) => h.id === 'tower'),
        JSON.stringify({ setting, inUse: inUse.map((h) => h.id), status: { enabled: status.enabled, engaged: status.engaged } }));
    }

    // ── LOS-02 off means silence on the wire ─────────────────────────────────────────────────────────
    {
      bigHits = 0;
      const placed = await router.runPlacedTask({ kind: 'deep-reasoning', prompt: 'weigh these two offers', timeoutMs: 2000 });
      await hosts.verifyLanHosts();
      check('LOS-02 OFF: a deep task and a verify send nothing to the tower; the deep task is refused, not placed there',
        bigHits === 0 && placed.ok === false && placed.outcome === 'refused' && placed.hostId === null,
        JSON.stringify({ bigHits, outcome: placed.outcome, hostId: placed.hostId }));
    }

    // ── LOS-03 turning it on ─────────────────────────────────────────────────────────────────────────
    {
      const out = hosts.setLanOffloadEnabled(true);
      const written = JSON.parse(readFileSync(file, 'utf8'));
      const mode = statSync(file).mode & 0o777;
      const setting = hosts.lanOffloadSetting();
      bigHits = 0;
      const placed = await router.runPlacedTask({ kind: 'deep-reasoning', prompt: 'weigh these two offers', timeoutMs: 4000 });
      check('LOS-03 ON: { enabled: true } written (0600), the tower is in use and the deep task is placed there',
        out.ok && written.enabled === true && Array.isArray(written.hosts) && mode === 0o600
          && setting.enabled && setting.source === 'file' && hosts.lanPlacementEngaged()
          && bigHits > 0 && placed.hostId === 'tower',
        JSON.stringify({ written, mode: mode.toString(8), setting, bigHits, hostId: placed.hostId, outcome: placed.outcome, reason: placed.reason }));
    }

    // ── LOS-04 the environment wins either way ──────────────────────────────────────────────────────
    {
      process.env.SOLOMON_LAN_OFFLOAD = 'off';
      const forcedOff = hosts.lanOffloadSetting();
      const offEngaged = hosts.lanPlacementEngaged();
      hosts.setLanOffloadEnabled(false);
      process.env.SOLOMON_LAN_OFFLOAD = 'on';
      const forcedOn = hosts.lanOffloadSetting();
      const onEngaged = hosts.lanPlacementEngaged();
      delete process.env.SOLOMON_LAN_OFFLOAD;
      const back = hosts.lanOffloadSetting();
      check('LOS-04 SOLOMON_LAN_OFFLOAD=off beats a file that says on, =on beats a file that says off, and the source is reported',
        !forcedOff.enabled && forcedOff.source === 'env' && !offEngaged
          && forcedOn.enabled && forcedOn.source === 'env' && onEngaged
          && !back.enabled && back.source === 'file',
        JSON.stringify({ forcedOff, forcedOn, back }));
    }

    // ── LOS-05 hosts from Settings ──────────────────────────────────────────────────────────────────
    {
      hosts.setLanOffloadEnabled(true);
      const pub = hosts.saveLanHost({ id: 'cloudy', label: 'Cloud box', baseUrl: 'http://34.120.1.9:11434', kind: 'ollama' });
      const edge = hosts.saveLanHost({ id: 'mac2', label: 'Mac', baseUrl: 'http://127.0.0.1:11434', kind: 'ollama', role: 'edge' });
      const first = hosts.saveLanHost({ id: 'studio', label: 'Studio', baseUrl: 'http://192.168.1.40:11434', kind: 'ollama', memoryGb: 32 });
      const second = hosts.saveLanHost({ id: 'studio', label: 'Mac Studio', baseUrl: 'http://192.168.1.41:11434', kind: 'ollama', memoryGb: 64 });
      const afterSave = JSON.parse(readFileSync(file, 'utf8'));
      const removed = hosts.removeLanHost('studio');
      const missing = hosts.removeLanHost('nope');
      const afterRemove = JSON.parse(readFileSync(file, 'utf8'));
      const studios = afterSave.hosts.filter((h: any) => h.id === 'studio');
      check('LOS-05 a public address and an edge entry are refused with a reason; a local host saves, the same id replaces it, the switch survives, remove works',
        !pub.ok && /public|local|address/i.test(pub.ok ? '' : pub.reason)
          && !edge.ok && /edge/i.test(edge.ok ? '' : edge.reason)
          && first.ok && second.ok && studios.length === 1 && studios[0].label === 'Mac Studio' && studios[0].role === 'big'
          && afterSave.enabled === true
          && removed.ok && removed.removed === true && missing.ok && missing.removed === false
          && !afterRemove.hosts.some((h: any) => h.id === 'studio') && afterRemove.enabled === true,
        JSON.stringify({ pub, edge, afterSave, afterRemove }));
    }

    // ── LOS-06 an unreadable file is never overwritten ───────────────────────────────────────────────
    {
      const broken = '{ "enabled": true, "hosts": [ oops';
      writeFileSync(file, broken);
      const out = hosts.setLanOffloadEnabled(false);
      const save = hosts.saveLanHost({ id: 'studio', label: 'Studio', baseUrl: 'http://192.168.1.40:11434', kind: 'ollama' });
      const bytes = readFileSync(file, 'utf8');
      check('LOS-06 an unreadable hosts file: the switch and the host edit are refused with the reason, the bytes are unchanged',
        !out.ok && /not valid JSON/.test(out.ok ? '' : out.reason) && !save.ok && bytes === broken,
        JSON.stringify({ out, save }));
      rmSync(file);
    }

    // ── LOS-07 the route ─────────────────────────────────────────────────────────────────────────────
    {
      const app = express();
      app.use(express.json());
      app.use('/api/lan-offload', lanOffloadRouter);
      const server = http.createServer(app);
      const base = await listen(server);
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await fetch(`${base}/api/lan-offload${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, body: await res.json() as any };
      };
      const get = await call('GET', '/');
      const bad = await call('PUT', '/enabled', { enabled: 'yes' });
      const on = await call('PUT', '/enabled', { enabled: true });
      const pub = await call('POST', '/hosts', { id: 'cloudy', label: 'Cloud', baseUrl: 'http://8.8.8.8:11434', kind: 'ollama' });
      const add = await call('POST', '/hosts', { id: 'studio', label: 'Studio', baseUrl: 'http://192.168.1.40:11434', kind: 'ollama' });
      const del404 = await call('DELETE', '/hosts/nope');
      const del = await call('DELETE', '/hosts/studio');
      server.closeAllConnections(); server.close();
      const index = readFileSync(join(process.cwd(), 'server', 'src', 'index.ts'), 'utf8');
      const mounted = /app\.use\('\/api\/lan-offload', authSessionMiddleware, requireRoles\(\['ROOT', 'OPERATOR'\]\)/.test(index);
      check('LOS-07 route: GET shows OFF + configured hosts; PUT needs a boolean; ON sticks; a public host is 400; unknown DELETE is 404; mounted behind an operator session',
        get.status === 200 && get.body.data.enabled === false && get.body.data.configuredHosts.some((h: any) => h.id === 'tower')
          && bad.status === 400 && on.status === 200 && on.body.data.enabled === true
          && pub.status === 400 && add.status === 200 && add.body.data.configuredHosts.some((h: any) => h.id === 'studio')
          && del404.status === 404 && del.status === 200 && !del.body.data.configuredHosts.some((h: any) => h.id === 'studio')
          && mounted,
        JSON.stringify({ get: get.status, bad: bad.status, on: on.status, pub: pub.status, add: add.status, del404: del404.status, del: del.status, mounted }));

      // ── LOS-08 no token anywhere ──────────────────────────────────────────────────────────────────
      const TOKEN = 'lan-secret-token-0123456789';
      hosts.sealLanHostToken('tower', TOKEN);
      const status = JSON.stringify(await router.readLanRouterStatus());
      check('LOS-08 a sealed host token never appears in the status or the route body',
        !status.includes(TOKEN) && !JSON.stringify(get.body).includes(TOKEN) && !JSON.stringify(on.body).includes(TOKEN), '');
    }
  } finally {
    bigServer.closeAllConnections(); bigServer.close();
  }
  harness.finish();
  process.exit(0);
}

main().catch((error) => { console.error(error); process.exit(1); });
