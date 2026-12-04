// CRM SPINE ROUTES (/api/crm) — engine-assist (LOCAL + FREE), the generic-MCP CRM binding, and the CRM
// live feeds for Solomon's map. Driven through the LIVE express router with injected fakes: no network.
//   ASSIST  default-deny entitlement · routes to the existing engines · brain 'solomon-local' ·
//           no billing/pricing/charge fields anywhere · a note comes back as a PROPOSED turn seed and
//           the CRM connector receives ZERO writes.
//   FEEDS   off until the operator toggles the lane AND the feed · inbound catalog-allowlisted reads ·
//           stale-copy fallback · the client model never polls.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-crm-spine-routes-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_INTERNET_ACCESS = '0';

let passed = 0;
const ok = (id: string, cond: unknown, detail = '') => { assert.ok(cond, `${id} ${detail}`); passed += 1; console.log(`  PASS ${id}`); };
const PRICING_KEY = /^(billing|billable|price|pricing|charge|charges|amount|cost|fee|rate|invoice)$/i;
function pricingKeys(value: unknown, path = ''): string[] {
  if (!value || typeof value !== 'object') return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (PRICING_KEY.test(k)) out.push(`${path}${k}`);
    out.push(...pricingKeys(v, `${path}${k}.`));
  }
  return out;
}

const CATALOG = JSON.stringify({ feeds: [
  { id: 'flights', label: 'Aircraft', kind: 'flight', status: 'live', refresh_ms: 12000, color: '#7fd4ff' },
  { id: 'fires', label: 'Fires', kind: 'fire', status: 'needs_key', hint: 'Add FIRMS_MAP_KEY.', refresh_ms: 600000, color: '#ff6b4a' },
] });
const FLIGHTS = JSON.stringify({ type: 'FeatureCollection', features: [
  { type: 'Feature', geometry: { type: 'Point', coordinates: [-112.07, 33.45] }, properties: { callsign: 'SWA1', html: '<b>x</b>', nested: { a: 1 } } },
  { type: 'Feature', geometry: { type: 'Point', coordinates: [999, 33] }, properties: {} },
] });

async function main(): Promise<void> {
  const express = (await import('../../server/node_modules/express/index.js')).default;
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  initDb();
  try { createTenant('primary', 'Primary Tenant'); } catch { /* reused root */ }
  const { createCrmSpineRouter } = await import('../../server/src/routes/crm-spine.js');
  const spine: any = await import('../../server/src/runtime/crm-connector.js');
  const local: any = await import('../../server/src/runtime/crm-connector-local.js');
  const { __resetCrmLiveFeedsForTest } = await import('../../server/src/runtime/crm-live-feeds.js');
  spine.__resetCrmRegistry(); local.__resetTenantCrmConnectors(); __resetCrmLiveFeedsForTest();

  // A remote MCP CRM that records EVERY tool call — the assist path must make none.
  const mcpCalls: string[] = [];
  const mcp = { callTool: async (tool: string) => { mcpCalls.push(tool); return { ok: true, isError: false, result: { structuredContent: { id: 'x' } }, error: null }; } };

  // Fake CRM feed origin: records every URL; `flightsMode` flips the flights endpoint to a timeout.
  const fetched: string[] = [];
  let flightsMode: 'ok' | 'TIMEOUT' = 'ok';
  let clock = 1_000_000;
  const feedFetcher = async (url: string) => {
    fetched.push(url);
    const path = new URL(url).pathname;
    const body = path === '/feeds/catalog' ? CATALOG : path === '/feeds/flights' ? (flightsMode === 'ok' ? FLIGHTS : 'TIMEOUT') : undefined;
    if (body === undefined) return { ok: false, code: 'HTTP_ERROR', reason: 'HTTP 404', url, status: 404 } as any;
    if (body === 'TIMEOUT') return { ok: false, code: 'TIMEOUT', reason: 'timed out', url } as any;
    return { ok: true, url, requestedUrl: url, status: 200, contentType: 'application/json', body, truncated: false, redirectChain: [], resolvedIp: '203.0.113.9', byteLength: body.length } as any;
  };

  const app = express();
  app.use('/api/crm', createCrmSpineRouter({ readAuth: [], operatorAuth: [], rootAuth: [], feedFetcher: feedFetcher as any, mcp, env: {} as NodeJS.ProcessEnv, now: () => clock }));
  const noMcpApp = express();
  noMcpApp.use('/api/crm', createCrmSpineRouter({ readAuth: [], operatorAuth: [], rootAuth: [], env: {} as NodeJS.ProcessEnv }));
  const server = app.listen(0); const server2 = noMcpApp.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/crm`;
  const base2 = `http://127.0.0.1:${(server2.address() as AddressInfo).port}/api/crm`;
  const get = async (u: string, b = base) => (await fetch(`${b}${u}`)).json() as Promise<any>;
  const post = async (u: string, body: object, b = base) => { const r = await fetch(`${b}${u}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() as any }; };

  try {
    // ── ASSIST: the tenant's own (operator) CRM, Solomon attached ──
    const expected: Record<string, string[]> = { 'map-data': ['osiris', 'gods-eye'], 'website-build': ['codegen', 'titan'], 'marketing-research': ['evidence-dashboard', 'task-queue'] };
    for (const [fn, engines] of Object.entries(expected)) {
      const r = await post('/assist', { fn });
      ok(`CSR-01 ${fn} → ${engines.join(' + ')} (existing engines), brain solomon-local`, r.json.ok && r.json.data.enabled === true && JSON.stringify(r.json.data.engines) === JSON.stringify(engines) && r.json.data.brain === 'solomon-local', JSON.stringify(r.json.data));
      ok(`CSR-02 ${fn} response carries no billing/pricing/charge field`, pricingKeys(r.json).length === 0, pricingKeys(r.json).join(','));
    }
    ok('CSR-03 unknown CRM function → 400', (await post('/assist', { fn: 'launch-rockets' })).status === 400);
    ok('CSR-04 a crmId that is not attached is refused (never swapped for another CRM)', (await post('/assist', { fn: 'map-data', crmId: 'nobody' })).status === 404);

    // ── DEFAULT-DENY: a client CRM with no stack / no brain ──
    const client = { crmId: 'client-basic', label: 'Basic Client CRM', party: 'Client', intake: 'pull', ownedByOperator: false, billing: 'custom-one-off',
      entitlement: { stacks: ['lead-finder'], brain: 'none' }, resultSurface: { target: 'lead-record', attachDevLinks: false, attachMarketPrice: false } };
    const noWrite = () => { throw new Error('connector write attempted'); };
    spine.registerCrmConnector({ binding: client, pullLeadsWithNewNotes: async () => [], upsertLead: noWrite, writeBack: noWrite, fileNote: noWrite, markNoteProcessed: noWrite });
    const denied = await post('/assist', { fn: 'website-build', crmId: 'client-basic', leadId: 'L1', note: 'build them a site' });
    ok('CSR-05 default-deny: stack not installed → disabled, NO engines, no proposal', denied.json.ok && denied.json.data.enabled === false && denied.json.data.engines.length === 0 && denied.json.data.proposal === null, JSON.stringify(denied.json.data));
    ok('CSR-06 default-deny reason is honest and names no price', /not installed|brain/i.test(denied.json.data.reason) && !/bill|\$|price|charge/i.test(denied.json.data.reason));

    // ── GENERIC-MCP BINDING ──
    const noConfig = await post('/bindings/mcp', { binding: { ...client, crmId: 'x' } }, base2);
    ok('CSR-07 MCP binding without SOLOMON_CRM_MCP_CONFIG → 409 (no secret in the body path)', noConfig.status === 409 && noConfig.json.error === 'MCP_CRM_NOT_CONFIGURED');
    const bad = await post('/bindings/mcp', { binding: { ...client, crmId: 'bad', ownedByOperator: true, billing: 'custom-one-off' } });
    ok('CSR-08 an inconsistent binding is rejected (assertBindingConsistent)', bad.status === 400);
    const remote = { crmId: 'client-remote', label: 'Client CRM (remote)', party: 'Hector', intake: 'pull', ownedByOperator: false, billing: 'custom-one-off',
      entitlement: { stacks: ['lead-finder', 'website-build'], brain: 'solomon' }, resultSurface: { target: 'lead-record', attachDevLinks: false, attachMarketPrice: false } };
    const bound = await post('/bindings/mcp', { binding: remote });
    ok('CSR-09 MCP binding registers the tenant spine on the remote CRM', bound.status === 200 && bound.json.data.crmId === 'client-remote' && local.resolveTenantCrmConnector('primary').binding.crmId === 'client-remote');

    // ── WRITES PROPOSED-ONLY over the remote binding ──
    const before = mcpCalls.length;
    const proposed = await post('/assist', { fn: 'website-build', leadId: 'L42', leadName: 'Corner Diner', note: 'build them a landing page' });
    ok('CSR-10 assist on the remote CRM → codegen + titan, local brain', proposed.json.data.enabled === true && proposed.json.data.crmId === 'client-remote' && proposed.json.data.brain === 'solomon-local');
    ok('CSR-11 the note comes back as a PROPOSED turn seed (committed:false, operator confirm required)', proposed.json.data.proposal?.committed === false && proposed.json.data.proposal.commit === 'operator-confirm-required' && proposed.json.data.proposal.turnSeed.userText === 'build them a landing page' && proposed.json.data.proposal.turnSeed.leadContext.leadId === 'L42');
    ok('CSR-12 ZERO connector writes: the remote CRM received no tool call', mcpCalls.length === before, mcpCalls.slice(before).join(','));
    const disabledForMap = await post('/assist', { fn: 'map-data' });
    ok('CSR-13 a stack the remote client did not install stays off', disabledForMap.json.data.enabled === false);

    const activity = await get('/assist/activity');
    ok('CSR-14 activity is informational only (no billing/pricing/charge keys) and counts this CRM\'s own use', activity.ok && activity.data.informational === true && activity.data.crmId === 'client-remote' && activity.data.byEngine.codegen === 1 && pricingKeys(activity).length === 0, JSON.stringify(activity.data));

    // ── LIVE FEEDS: off by default, no fetch ──
    const off = await get('/live-feeds');
    ok('CSR-15 feeds OFF by default: nothing listed, nothing fetched', off.ok && off.data.off === true && off.data.feeds.length === 0 && fetched.length === 0);
    const offFeed = await get('/live-feeds/flights');
    ok('CSR-16 a feed read while the lane is off returns off and fetches nothing', offFeed.data.off === true && offFeed.data.features.length === 0 && fetched.length === 0);

    ok('CSR-17 toggling needs a boolean', (await post('/live-feeds/toggles', { on: 'yes' })).status === 400);
    ok('CSR-18 a malformed feed id cannot be toggled', (await post('/live-feeds/toggles', { feedId: '../admin', on: true })).status === 400);
    await post('/live-feeds/toggles', { on: true });
    const listed = await get('/live-feeds');
    ok('CSR-19 master ON → the CRM catalog is read (allowlist); each feed carries its own switch, default off', listed.data.off === false && listed.data.feeds.length === 2 && listed.data.feeds.every((f: any) => f.on === false) && fetched.every((u) => u.startsWith('https://www.ronininc.org/feeds/')));
    const stillOff = await get('/live-feeds/flights');
    ok('CSR-20 master on but the feed itself off → off, the feed is not fetched', stillOff.data.off === true && !fetched.some((u) => u.endsWith('/feeds/flights')));

    await post('/live-feeds/toggles', { feedId: 'flights', on: true });
    const live = await get('/live-feeds/flights');
    ok('CSR-21 feed ON → sanitized FeatureCollection (bad coords dropped, nested props dropped)', live.data.ok === true && live.data.featureCount === 1 && live.data.features[0].properties.callsign === 'SWA1' && !('nested' in live.data.features[0].properties));
    await post('/live-feeds/toggles', { feedId: 'admin', on: true });
    const unlisted = await get('/live-feeds/admin');
    ok('CSR-22 a toggled-on id the catalog does not list is refused and never fetched', unlisted.data.ok === false && /not a feed the CRM lists/.test(unlisted.data.reason) && !fetched.some((u) => u.endsWith('/feeds/admin')));

    flightsMode = 'TIMEOUT'; clock += 60_000;
    const stale = await get('/live-feeds/flights');
    ok('CSR-23 a failed refresh serves the last good copy marked STALE', stale.data.ok === true && stale.data.stale === true && stale.data.featureCount === 1 && /copy from/.test(stale.data.reason));

    await post('/live-feeds/toggles', { on: false });
    const count = fetched.length;
    const masterOff = await get('/live-feeds/flights');
    ok('CSR-24 master OFF again → every feed off, nothing fetched', masterOff.data.off === true && fetched.length === count);

    // ── EVENTS, NOT POLLING: the map consumer reads on view / on toggle only ──
    const model = readFileSync(new URL('../../app/src/dashboard/godseye/crmLiveLayers.ts', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const dossier = readFileSync(new URL('../../app/src/dashboard/godseye/PlaceIntelDossier.tsx', import.meta.url), 'utf8');
    const hook = dossier.slice(dossier.indexOf('function useCrmLiveLayers'), dossier.indexOf('export function PlaceIntelDossier'));
    ok('CSR-25 the CRM layers model + hook never poll (no setInterval/setTimeout)', !/setInterval|setTimeout/.test(model) && hook.length > 0 && !/setInterval|setTimeout/.test(hook));
    ok('CSR-26 the dossier offers per-feed operator toggles and draws only switched-on layers', /data-crm-feed-toggle=\{feed\.id\}/.test(dossier) && /data-crm-feed-toggle="master"/.test(dossier) && /feed\.on && feed\.status === 'live'/.test(model));
    const index = readFileSync(new URL('../../server/src/index.ts', import.meta.url), 'utf8');
    ok('CSR-27 the router is registered in index.ts at /api/crm', /app\.use\('\/api\/crm', optionalAuthSessionMiddleware, crmSpineRouter\)/.test(index));
  } finally {
    server.close(); server2.close();
  }
  console.log(`\nCRM SPINE ROUTES: ${passed} passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
