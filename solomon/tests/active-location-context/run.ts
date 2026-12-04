import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the map's data OUTLIVES the map UI: a compact location snapshot persists per tenant and a
// woken Solomon reads it as ambient grounding for every task. The RPG map surface is a UI gimmick;
// this is the data fuel — where the operator is, nearby opportunity, and the OSIRIS/God's Eye layers
// available to ground a render of a real place. Hermetic: pure store + formatter, zero I/O.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const m: any = await import(join(root, 'server/src/runtime/active-location-context.ts'));
  const { setActiveLocationContext, getActiveLocationContext, locationGroundingLine, __resetActiveLocationContext } = m;

  __resetActiveLocationContext();

  // Unknown tenant → null (never a stale/faked fix).
  assert.equal(getActiveLocationContext('t-none'), null);
  assert.equal(locationGroundingLine(null), null, 'no context → no grounding line (honest)');

  // Persist a snapshot (as the map route would), then a woken turn reads it back.
  const targets = Array.from({ length: 20 }, (_, i) => ({ name: `Biz ${i}`, category: 'restaurant', vertical: 'both', lat: 33.45 + i * 1e-4, lng: -112.07, hasWebsite: i % 2 === 0 }));
  const saved = setActiveLocationContext({
    tenantId: 't-phx', source: 'ip', lat: 33.4484, lng: -112.074,
    region: { key: 'phx', label: 'Phoenix Metro' },
    opportunitySummary: { total: 82, money: 60, recharge: 22, primeNoSite: 41 },
    topTargets: targets,
    world: { osiris: true, godsEye: true },
  });
  assert.equal(saved.topTargets.length, 12, 'top targets are bounded (never an unbounded dump)');
  assert.ok(saved.updatedAt > 0, 'stamped');

  const got = getActiveLocationContext('t-phx');
  assert.ok(got, 'a woken Solomon can read the persisted place');
  assert.equal(got.region.label, 'Phoenix Metro');
  assert.equal(got.opportunitySummary.primeNoSite, 41);
  assert.equal(got.world.osiris, true);

  // The grounding line names the place, the world layers, and the opportunity in one bounded string.
  const line = locationGroundingLine(got);
  assert.ok(line.includes('Phoenix Metro'), 'names the place');
  assert.ok(/OSIRIS/.test(line) && /God's Eye/.test(line), 'names the world layers available to ground a render');
  assert.ok(line.includes('60') && line.includes('41'), 'carries the opportunity fuel (targets, no-site)');
  assert.ok(line.length <= 500, 'fits the ambientContextFragments cap — never floods the turn');

  // A place with no fix but with... actually no coords → no grounding place → null line.
  setActiveLocationContext({ tenantId: 't-nofix', source: 'none', lat: null, lng: null, region: null,
    opportunitySummary: { total: 0, money: 0, recharge: 0, primeNoSite: 0 }, topTargets: [], world: { osiris: false, godsEye: false } });
  assert.equal(locationGroundingLine(getActiveLocationContext('t-nofix')), null, 'no place → no grounding (never a fabricated location)');

  // Tenants are isolated — one tenant's place never leaks into another's grounding.
  assert.equal(getActiveLocationContext('t-phx').tenantId, 't-phx');
  assert.notEqual(getActiveLocationContext('t-phx').region, getActiveLocationContext('t-nofix')?.region);

  console.log('PASS active-location-context — the map snapshot persists per tenant, bounded, tenant-isolated; a woken Solomon reads it as ambient grounding fuel (place + world layers + opportunity), honest null when there is no place');
  console.log('\nALL PASS — the map data outlives the map UI and fuels every task after wake');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
